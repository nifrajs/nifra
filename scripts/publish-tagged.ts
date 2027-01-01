/**
 * Publishes each package that names its own dist-tag in `publishConfig.tag`, before `changeset publish`.
 * Changesets passes `--tag latest` for every package, which overrides `publishConfig`; it then skips a
 * version npm already holds.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

interface Pkg {
  name?: string
  version?: string
  private?: boolean
  publishConfig?: { tag?: string }
}

/** Runs one `npm` command in `cwd`, killed after `timeoutMs`; tests pass a recorder. */
export type NpmRunner = (
  args: readonly string[],
  cwd: string,
  timeoutMs?: number,
) => Promise<{ exitCode: number; stdout: string }>

export interface Clock {
  now(): number
  sleep(ms: number): Promise<unknown>
}

const realClock: Clock = { now: () => performance.now(), sleep: Bun.sleep }

/** The dist-tag a manifest asks for, when it is not `latest`. */
export function ownDistTag(pkg: Pkg): string | undefined {
  const tag = pkg.publishConfig?.tag
  return tag === "latest" ? undefined : tag
}

/** `npm publish` returns before npm lists the version. All tagged packages share this wait. */
const LISTED_DEADLINE_MS = 15 * 60_000
const LISTED_DELAY_MS = 10_000

interface Release {
  spec: string
  version: string
  tag: string
  dir: string
}

async function isListed(npm: NpmRunner, release: Release, timeoutMs?: number): Promise<boolean> {
  const view = await npm(["view", release.spec, "version"], release.dir, timeoutMs)
  return view.exitCode === 0 && view.stdout.trim() === release.version
}

/**
 * Returns the `name@version` specs that npm does not list afterwards. `changeset publish` publishes an
 * unlisted version again, gets a 409, and leaves out the packages that depend on it.
 */
export async function publishTagged(
  pkgsDir: string,
  npm: NpmRunner,
  log: (line: string) => void = console.log,
  clock: Clock = realClock,
): Promise<string[]> {
  const failed: string[] = []
  let unlisted: Release[] = []
  for (const entry of readdirSync(pkgsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = join(pkgsDir, entry.name)
    let pkg: Pkg
    try {
      pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
    } catch {
      continue
    }
    const tag = ownDistTag(pkg)
    if (tag === undefined || !pkg.name || !pkg.version || pkg.private) continue
    const release = { spec: `${pkg.name}@${pkg.version}`, version: pkg.version, tag, dir }
    if (await isListed(npm, release)) {
      log(`- already published ${release.spec}`)
      continue
    }
    const result = await npm(["publish", "--tag", tag, "--access", "public"], dir)
    if (result.exitCode === 0) unlisted.push(release)
    else {
      log(`✗ failed: ${release.spec}`)
      failed.push(release.spec)
    }
  }

  const deadline = clock.now() + LISTED_DEADLINE_MS
  while (unlisted.length > 0 && clock.now() < deadline) {
    const still: Release[] = []
    for (const release of unlisted) {
      const left = Math.ceil(deadline - clock.now())
      if (left > 0 && (await isListed(npm, release, left)))
        log(`✓ ${release.spec} → ${release.tag}`)
      else still.push(release)
    }
    unlisted = still
    const left = deadline - clock.now()
    if (unlisted.length > 0 && left > 0) await clock.sleep(Math.min(LISTED_DELAY_MS, left))
  }
  for (const { spec } of unlisted) {
    log(`✗ published, but npm does not list it yet: ${spec}`)
    failed.push(spec)
  }
  return failed
}

/** An {@link NpmRunner} over a real command; its output still reaches the job log. */
export function commandRunner(command: readonly string[]): NpmRunner {
  return async (args, cwd, timeoutMs) => {
    const child = Bun.spawn([...command, ...args], {
      cwd,
      stdout: "pipe",
      stderr: "inherit",
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
      ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
      killSignal: "SIGKILL",
    })
    const [stdout, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited])
    process.stdout.write(stdout)
    return { exitCode, stdout }
  }
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..")
  const failed = await publishTagged(join(root, "packages"), commandRunner(["npm"]))
  // A failure stops the chain: `changeset publish` would put the same version on `latest`.
  if (failed.length > 0) {
    console.error(`publish-tagged: not published or not listed: ${failed.join(", ")}`)
    process.exit(1)
  }
}
