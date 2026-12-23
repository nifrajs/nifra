/**
 * Publishes each package that names its own dist-tag in `publishConfig.tag`, before `changeset publish`.
 * Changesets passes `--tag latest` for every package, which overrides `publishConfig`; it then skips a
 * version npm already holds.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { $ } from "bun"

interface Pkg {
  name?: string
  version?: string
  private?: boolean
  publishConfig?: { tag?: string }
}

/** Runs one `npm` command in `cwd`; the publish flow passes the real CLI, tests a recorder. */
export type NpmRunner = (
  args: readonly string[],
  cwd: string,
) => Promise<{ exitCode: number; stdout: string }>

/** The dist-tag a manifest asks for, when it is not `latest`. */
export function ownDistTag(pkg: Pkg): string | undefined {
  const tag = pkg.publishConfig?.tag
  return tag === "latest" ? undefined : tag
}

/** Returns the `name@version` specs that could not be published. */
export async function publishTagged(
  pkgsDir: string,
  npm: NpmRunner,
  log: (line: string) => void = console.log,
): Promise<string[]> {
  const failed: string[] = []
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
    const spec = `${pkg.name}@${pkg.version}`
    const view = await npm(["view", spec, "version"], dir)
    if (view.exitCode === 0 && view.stdout.trim() === pkg.version) {
      log(`- already published ${spec}`)
      continue
    }
    const result = await npm(["publish", "--tag", tag, "--access", "public"], dir)
    if (result.exitCode === 0) log(`✓ ${spec} → ${tag}`)
    else {
      log(`✗ failed: ${spec}`)
      failed.push(spec)
    }
  }
  return failed
}

const realNpm: NpmRunner = async (args, cwd) => {
  const result = await $`npm ${args}`.cwd(cwd).nothrow()
  return { exitCode: result.exitCode, stdout: result.stdout.toString() }
}

if (import.meta.main) {
  const failed = await publishTagged(join(resolve(import.meta.dir, ".."), "packages"), realNpm)
  // A failure stops the chain: `changeset publish` would put the same version on `latest`.
  if (failed.length > 0) {
    console.error(`publish-tagged: not published: ${failed.join(", ")}`)
    process.exit(1)
  }
}
