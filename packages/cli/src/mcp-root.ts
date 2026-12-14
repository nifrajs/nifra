/**
 * Project-root resolution for the stdio MCP server - the answer to the "silently rooted at the wrong
 * project" footgun. The server never trusts a bare `process.cwd()` again:
 *
 *   1. An explicit `nifra mcp <dir>` argument is taken literally (human configuration wins).
 *   2. A cwd guess walks UP to the nearest nifra marker (a `package.json` depending on `@nifrajs/*`,
 *      or a `nifra.config.ts` monorepo root), so running from a subdirectory still finds the project.
 *      When nothing above is a project but the spawn directory is a package-manager workspace root
 *      (`package.json` `workspaces`) with exactly one nifra member, the server adopts that member.
 *   3. The client's MCP `roots` (its workspace folders) are requested after the handshake. When the
 *      guess found no project - or found one DISJOINT from every workspace root - and exactly one
 *      workspace root (or one member of a workspace-root folder) is a nifra project, the server
 *      adopts it.
 *   4. What cannot be resolved fails CLOSED: project-scoped tools refuse with a remediation message
 *      instead of describing whatever directory the server happened to start in.
 *
 * Everything here is pure state + fs probes; the I/O wiring lives in `./mcp.ts`.
 */

import { readdir, readFile, realpath, stat } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

/** How the current root was chosen. `arg` = explicit `nifra mcp <dir>`; `cwd` = the spawn directory;
 * `parent` = a marker found walking up from cwd; `workspace` = the one nifra member of the spawn
 * directory's package-manager workspaces; `client-root` = adopted from the client's MCP roots. */
export type McpRootSource = "arg" | "cwd" | "parent" | "workspace" | "client-root"

export interface McpRootState {
  /** Absolute directory every project-scoped tool operates on. */
  readonly root: string
  readonly source: McpRootSource
  /** Whether `root` carries a nifra marker. `false` fails project tools closed. */
  readonly isProject: boolean
  /** The client's workspace roots (absolute paths), or `null` until (unless) the client answers
   * `roots/list`. `null` disables mismatch detection - no data is not a mismatch. */
  readonly clientRoots: readonly string[] | null
  /** Nifra members of the spawn directory's workspaces when there were several to choose from - the
   * remediation list, since adopting one of them would be a guess. */
  readonly workspaceCandidates?: readonly string[]
}

const MAX_CLIENT_ROOTS = 64
const MAX_ROOT_URI_LENGTH = 16_384
const MAX_ROOT_PATH_LENGTH = 4_096
/** Workspace members probed per workspace root. A monorepo larger than this is pointed at explicitly
 * (`nifra mcp <dir>`) rather than scanned on every server start. */
const MAX_WORKSPACE_MEMBERS = 256
/** Directories one workspace probe may read while matching member patterns. */
const MAX_WORKSPACE_DIRECTORIES = 4_096

/** A directory is a nifra project when its `package.json` depends on any `@nifrajs/*` package, or it
 * is a `nifra.config.ts` monorepo root. Backend-only projects (no web config, no `routes/`) count -
 * the marker is the dependency, not the app shape. */
export async function isNifraProjectDir(dir: string): Promise<boolean> {
  if (await Bun.file(`${dir}${sep}nifra.config.ts`).exists()) return true
  try {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: JSON.parse returns unknown; parsed payload shape is validated by callers/schema
    const pkg = JSON.parse(await readFile(`${dir}${sep}package.json`, "utf8")) as Record<
      string,
      unknown
    >
    for (const section of ["dependencies", "devDependencies", "peerDependencies"]) {
      const deps = pkg[section]
      if (typeof deps !== "object" || deps === null) continue
      for (const name of Object.keys(deps)) if (name.startsWith("@nifrajs/")) return true
    }
  } catch {
    // No package.json, or unparseable - not a project marker either way.
  }
  return false
}

/** Nearest ancestor (including `start` itself) that is a nifra project, or `null`. */
export async function findNifraRoot(start: string): Promise<string | null> {
  let dir = start
  for (;;) {
    if (await isNifraProjectDir(dir)) return dir
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/** The `workspaces` globs a `package.json` declares (the array form, or Yarn's `{ packages }`), or
 * `null` when the directory is not a workspace root. Negated patterns are dropped: they only exclude. */
async function workspacePatterns(dir: string): Promise<readonly string[] | null> {
  let field: unknown
  try {
    field =
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: JSON.parse returns unknown; parsed payload shape is validated by callers/schema
      (JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as Record<string, unknown>)
        .workspaces
  } catch {
    return null
  }
  const list = Array.isArray(field)
    ? field
    : typeof field === "object" && field !== null
      ? // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        (field as { packages?: unknown }).packages
      : undefined
  if (!Array.isArray(list)) return null
  return list.filter(
    (pattern): pattern is string =>
      typeof pattern === "string" &&
      pattern !== "" &&
      !pattern.startsWith("!") &&
      !patternLeavesRoot(pattern),
  )
}

/** An absolute pattern or one with a `..` segment names a directory outside the workspace root, so
 * a manifest could otherwise make the server adopt a neighbouring project. */
function patternLeavesRoot(pattern: string): boolean {
  return isAbsolute(pattern) || pattern.split(/[\\/]/).includes("..")
}

/** Whether `member` resolves, symlinks followed, to somewhere inside `rootReal`. */
async function insideRoot(rootReal: string, member: string): Promise<boolean> {
  const real = await realpath(member).catch(() => null)
  if (real === null) return false
  const rel = relative(rootReal, real)
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * The directories under `dir` that `pattern` matches and that hold a `package.json`, in name order. A
 * walk rather than a glob scan: a `**` pattern would otherwise descend every `node_modules` below it,
 * where a member never lives. It starts at the pattern's literal prefix, stops at the pattern's depth
 * unless it has a `**`, skips dot directories, and draws on one directory budget for the whole probe.
 */
async function workspaceMatches(
  dir: string,
  pattern: string,
  budget: { directories: number },
): Promise<string[]> {
  const segments = pattern
    .replace(/^\.\//, "")
    .replace(/(?<!\/)\/+$/, "")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
  const firstGlob = segments.findIndex((segment) => /[*?[{]/.test(segment))
  const prefix = firstGlob === -1 ? segments : segments.slice(0, firstGlob)
  const depth = segments.includes("**") ? Number.POSITIVE_INFINITY : segments.length
  const glob = new Bun.Glob(segments.join("/"))
  const found: string[] = []
  const queue: { readonly path: string; readonly depth: number }[] = [
    { path: prefix.join("/"), depth: prefix.length },
  ]
  for (const next of queue) {
    if (budget.directories <= 0) break
    budget.directories -= 1
    const absolute = join(dir, next.path)
    if (next.path !== "" && glob.match(next.path) && (await isFile(join(absolute, "package.json"))))
      found.push(next.path)
    if (next.depth >= depth) continue
    const entries = await readdir(absolute, { withFileTypes: true }).catch(() => [])
    const names = entries
      .filter(
        (entry) =>
          entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith("."),
      )
      .map((entry) => entry.name)
      .sort()
    for (const name of names) {
      queue.push({ path: next.path === "" ? name : `${next.path}/${name}`, depth: next.depth + 1 })
    }
  }
  return found
}

const isFile = (path: string): Promise<boolean> =>
  stat(path)
    .then((info) => info.isFile())
    .catch(() => false)

/**
 * `dir`'s package-manager workspace members, in declaration order; `null` when `dir` declares no
 * `workspaces`. A member is a directory a pattern matches that holds a `package.json`; `node_modules`
 * is never a member.
 */
export async function workspaceMemberDirs(dir: string): Promise<string[] | null> {
  const patterns = await workspacePatterns(dir)
  if (patterns === null) return null
  const members = new Set<string>()
  const budget = { directories: MAX_WORKSPACE_DIRECTORIES }
  const rootReal = await realpath(dir).catch(() => dir)
  for (const pattern of patterns) {
    for (const member of await workspaceMatches(dir, pattern, budget)) {
      if (members.size === MAX_WORKSPACE_MEMBERS) break
      if (await insideRoot(rootReal, join(dir, member))) members.add(join(dir, member))
    }
  }
  return [...members]
}

/** The nifra projects among `dir`'s workspace members, in declaration order. */
export async function workspaceProjects(dir: string): Promise<string[]> {
  const projects: string[] = []
  for (const member of (await workspaceMemberDirs(dir)) ?? [])
    if (await isNifraProjectDir(member)) projects.push(member)
  return projects
}

/** Initial root state. An explicit dir is taken literally (no walk-up - the human named it); a cwd
 * guess walks up so a subdirectory spawn still lands on the project, then tries the spawn directory's
 * workspace members so a monorepo root finds its one nifra app. */
export async function resolveRootState(
  requested: string,
  explicit: boolean,
): Promise<McpRootState> {
  if (explicit) {
    return {
      root: requested,
      source: "arg",
      isProject: await isNifraProjectDir(requested),
      clientRoots: null,
    }
  }
  const found = await findNifraRoot(requested)
  if (found !== null) {
    return {
      root: found,
      source: found === requested ? "cwd" : "parent",
      isProject: true,
      clientRoots: null,
    }
  }
  const members = await workspaceProjects(requested)
  if (members.length === 1) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
    return { root: members[0] as string, source: "workspace", isProject: true, clientRoots: null }
  }
  const obj: {
    workspaceCandidates?: string[]
    root: string
    source: "cwd"
    isProject: false
    clientRoots: null
  } = {
    root: requested,
    source: "cwd",
    isProject: false,
    clientRoots: null,
  }
  if (members.length > 1) obj.workspaceCandidates = members
  return obj
}

/** `file://` roots from a `roots/list` result, as absolute paths. Non-file and malformed URIs are
 * skipped - the client owns that list, this server only reads it. */
export function pathsFromRootsResult(result: unknown): string[] {
  if (typeof result !== "object" || result === null) return []
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
  const roots = (result as { roots?: unknown }).roots
  if (!Array.isArray(roots)) return []
  const paths: string[] = []
  const seen = new Set<string>()
  for (const entry of roots) {
    if (paths.length >= MAX_CLIENT_ROOTS) break
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
    const uri = (entry as { uri?: unknown })?.uri
    if (typeof uri !== "string" || uri.length > MAX_ROOT_URI_LENGTH || !uri.startsWith("file://"))
      continue
    try {
      const parsed = new URL(uri)
      // A remote file host is a UNC path on Windows, not a local workspace root. MCP roots are
      // intentionally local-only here: accepting it would let a client silently point the server
      // at a different machine/share. `localhost` is the only equivalent spelling we accept.
      if (
        parsed.protocol !== "file:" ||
        (parsed.hostname !== "" && parsed.hostname !== "localhost")
      )
        continue
      const path = fileURLToPath(parsed)
      if (path.length === 0 || path.length > MAX_ROOT_PATH_LENGTH || path.includes("\0")) continue
      if (seen.has(path)) continue
      seen.add(path)
      paths.push(path)
    } catch {
      // Malformed URI - skip.
    }
  }
  return paths
}

const contains = (parent: string, child: string): boolean => {
  const distance = relative(resolve(parent), resolve(child))
  return (
    distance === "" ||
    (distance !== ".." && !distance.startsWith(`..${sep}`) && !isAbsolute(distance))
  )
}

/** True when the server root and the client's workspace are DISJOINT - neither contains the other.
 * A server rooted at a monorepo whose sub-app is the open workspace (or vice versa) is not a
 * mismatch; a "server points at repo A, workspace is repo B" split is. */
export function rootMismatch(state: McpRootState): boolean {
  if (state.clientRoots === null || state.clientRoots.length === 0) return false
  return !state.clientRoots.some(
    (workspaceRoot) => contains(workspaceRoot, state.root) || contains(state.root, workspaceRoot),
  )
}

/**
 * Fold the client's workspace roots into the state, adopting one of them when the current root is
 * wrong and the correction is unambiguous: the root was GUESSED (never an explicit `nifra mcp <dir>`),
 * it is not a project - or is one disjoint from the whole workspace - and exactly ONE candidate exists
 * (see {@link nifraCandidates}). Ambiguity (zero or several candidates) adopts nothing; the guard's
 * remediation message lists the candidates instead.
 */
export async function applyClientRoots(
  state: McpRootState,
  paths: readonly string[],
): Promise<McpRootState> {
  const next: McpRootState = { ...state, clientRoots: paths }
  if (state.source === "arg") return next
  if (next.isProject && !rootMismatch(next)) return next
  const candidates = await nifraCandidates(paths)
  if (candidates.length !== 1) return next
  return {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
    root: candidates[0] as string,
    source: "client-root",
    isProject: true,
    clientRoots: paths,
  }
}

/** The nifra projects the client's workspace roots name: each root that is a project itself, and
 * otherwise the nifra members of a root that is a package-manager workspace. The remediation list
 * when adoption was ambiguous. */
export async function nifraCandidates(paths: readonly string[]): Promise<string[]> {
  const candidates: string[] = []
  for (const path of paths) {
    if (await isNifraProjectDir(path)) candidates.push(path)
    else for (const member of await workspaceProjects(path)) candidates.push(member)
  }
  return candidates
}

const REMEDIATION =
  "Fix: start the client in the project directory, register the server project-scoped " +
  "(`nifra init-agents` writes .mcp.json), or point it explicitly: `nifra mcp <dir>`."

/** Per-call verdict for the tool guard: `blocked` set = project tools refuse with that message;
 * otherwise `note` is appended to every project tool result so the effective root stays visible. */
export interface McpRootVerdict {
  readonly blocked?: string
  readonly note: string
}

export async function rootVerdict(state: McpRootState): Promise<McpRootVerdict> {
  const workspace =
    state.clientRoots !== null && state.clientRoots.length > 0
      ? ` Client workspace roots: ${state.clientRoots.join(", ")}.`
      : ""
  if (!state.isProject) {
    const candidates = [
      ...new Set([
        ...(state.workspaceCandidates ?? []),
        ...(state.clientRoots !== null ? await nifraCandidates(state.clientRoots) : []),
      ]),
    ]
    const hint =
      candidates.length > 1
        ? ` Several workspace folders are nifra projects (${candidates.join(", ")}) - pass one: \`nifra mcp <dir>\`.`
        : ""
    return {
      blocked:
        `No nifra project at ${state.root} (no package.json with an @nifrajs/* dependency, no nifra.config.ts). ` +
        `This server only serves the project it is rooted in.${workspace}${hint} ${REMEDIATION}`,
      note: "",
    }
  }
  if (rootMismatch(state)) {
    if (state.source === "arg") {
      // Explicit human configuration wins - annotate, don't block.
      return {
        note: `[nifra] project root: ${state.root} (explicit dir, outside the client workspace)`,
      }
    }
    return {
      blocked:
        `Wrong project: this MCP server is rooted at ${state.root}, which is disjoint from your ` +
        `client's workspace.${workspace} Results would describe a different codebase. ${REMEDIATION}`,
      note: "",
    }
  }
  return { note: `[nifra] project root: ${state.root}` }
}

/** The `initialize`/`server-discover` instructions line announcing the effective root. */
export function rootInstructions(state: McpRootState, drift?: ToolingDrift): string {
  if (!state.isProject) {
    return `WARNING: no nifra project at ${state.root} - project tools will refuse until the server is started in (or pointed at) a nifra project. ${REMEDIATION}`
  }
  return `Serving the nifra project at ${state.root}.${drift === undefined ? "" : ` ${driftNote(drift)}`}`
}

/** A version split between the CLI answering and the nifra the project actually builds with. */
export interface ToolingDrift {
  /** The running CLI's version. */
  readonly cli: string
  /** The version installed in the project. */
  readonly project: string
  /** Which installed package was compared (`@nifrajs/cli` when present, else `@nifrajs/core`). */
  readonly package: string
}

/** One line, on `initialize` and on every project tool result: the answer may describe a different
 * nifra than the project compiles against - stale types, checks, and docs all read as authoritative. */
export const driftNote = (drift: ToolingDrift): string =>
  `WARNING: this server runs nifra CLI ${drift.cli}, but the project installs ${drift.package} ${drift.project}. ` +
  "Types, checks, and docs may describe a different version than your code builds with. " +
  `Fix: point the project's MCP launch at the nifra it installs with \`${syncMcpCommand(drift.cli)}\` (run in the project directory), then restart the agent. ` +
  "If this server is not launched from the project's .mcp.json, run the project's own CLI instead (`bunx --bun nifra mcp` from the project directory, or point the client at ./node_modules/.bin/nifra)."

/** Feature-level agreement. Patch drift is not reported: it never changes the surface being described. */
const featureVersion = (version: string): string => version.split(".").slice(0, 2).join(".")

async function installedVersion(root: string, name: string): Promise<string | undefined> {
  let dir = root
  for (let depth = 0; depth < 8; depth++) {
    try {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: JSON.parse returns unknown; parsed payload shape is validated by callers/schema
      const meta = JSON.parse(
        await readFile(
          `${dir}${sep}node_modules${sep}${name.split("/").join(sep)}${sep}package.json`,
          "utf8",
        ),
      ) as { version?: unknown }
      if (typeof meta.version === "string" && meta.version.length > 0) return meta.version
    } catch {
      // Not installed at this level - keep walking up (a monorepo app hoists to the repo root).
    }
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
  return undefined
}

/**
 * Compare the running CLI against the nifra the project installs. An agent that asks an older (or
 * newer) CLI about a project gets confident answers about a surface the project does not have -
 * the version sprawl is invisible because every answer still looks authoritative.
 */
export async function detectToolingDrift(
  root: string,
  cliVersion: string,
): Promise<ToolingDrift | undefined> {
  const installed = await installedNifraVersion(root)
  if (installed === undefined) return undefined
  return featureVersion(installed.version) === featureVersion(cliVersion)
    ? undefined
    : { cli: cliVersion, project: installed.version, package: installed.package }
}

/**
 * The nifra the project builds with: its `@nifrajs/cli` when installed, else its `@nifrajs/core`
 * (`fixed` versioning keeps the two in lockstep, so either names the CLI that matches the project).
 * The version drift detection compares against and the version `init-agents --sync-mcp` pins to.
 */
export async function installedNifraVersion(
  root: string,
): Promise<{ readonly package: string; readonly version: string } | undefined> {
  for (const name of ["@nifrajs/cli", "@nifrajs/core"]) {
    const version = await installedVersion(root, name)
    if (version !== undefined) return { package: name, version }
  }
  return undefined
}

/** The command that points a project's MCP launch at the nifra it installs. Named with the running
 * CLI's own exact version: the binary printing this is the one known to have `--sync-mcp`, and it pins
 * to the project's version, not its own. */
export const syncMcpCommand = (cliVersion: string): string =>
  `bunx @nifrajs/cli@${cliVersion} init-agents --sync-mcp`

/** Tool names served from the bundled corpus; they do not depend on the project root. */
const PROJECT_FREE_TOOLS = new Set(["nifra_docs", "nifra_example", "nifra_types", "nifra_learn"])

/**
 * Wrap project-scoped tools with root trust. A bad root refuses in-band; a good root stamps every
 * result so the agent can see which project answered. Docs tools pass through untouched.
 */
export function guardTools(
  tools: import("./mcp-protocol.ts").McpTool[],
  verdict: McpRootVerdict,
): import("./mcp-protocol.ts").McpTool[] {
  return tools.map((tool) => {
    if (PROJECT_FREE_TOOLS.has(tool.name)) return tool
    return {
      ...tool,
      handler: async (
        args: Record<string, unknown>,
        context: import("./mcp-protocol.ts").McpToolContext,
      ): Promise<import("./mcp-protocol.ts").McpToolResult> => {
        if (verdict.blocked !== undefined) {
          return { content: [{ type: "text", text: verdict.blocked }], isError: true }
        }
        const result = await tool.handler(args, context)
        const note: import("./mcp-protocol.ts").McpContentBlock = {
          type: "text",
          text: verdict.note,
        }
        if (typeof result === "string") {
          return { content: [{ type: "text", text: result }, note] }
        }
        return { ...result, content: [...(result.content ?? []), note] }
      },
    }
  })
}

/** Whether the client's initialize params declare the roots capability. */
export function clientSupportsRoots(params: Record<string, unknown> | undefined): boolean {
  const capabilities = params?.capabilities
  if (typeof capabilities !== "object" || capabilities === null) return false
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
  const roots = (capabilities as { roots?: unknown }).roots
  return typeof roots === "object" && roots !== null
}
