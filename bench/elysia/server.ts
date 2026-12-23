import { join } from "node:path"
import { bundleDir, type ElysiaApp, type Runtime } from "./paths.mjs"

const built = new Set<string>()
const DENO = ["deno", "run", "--allow-net", "--allow-env", "--allow-read", "--no-check"]

/** The command that serves `app` on `port`, building its bundle first. */
export function elysiaCommand(app: ElysiaApp, runtime: Runtime, port: number): string[] {
  const server = join(bundleDir(app, runtime), "main.js")
  if (!built.has(server)) {
    const build = Bun.spawnSync(["bun", join(import.meta.dir, "build.ts"), app, runtime], {
      stdout: "inherit",
      stderr: "inherit",
    })
    if (build.exitCode !== 0) throw new Error(`elysia ${app} (${runtime}) did not build`)
    built.add(server)
  }
  const command = runtime === "deno" ? DENO : [runtime]
  return [...command, server, String(port)]
}
