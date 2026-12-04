/** Spawn the fixture server (`_serve.ts`) as a real child process and wait for its `ready <port>`
 * line. Shared by the ops benches so every measurement is against a real socket, not in-process. */

export interface SpawnedServer {
  readonly port: number
  readonly proc: ReturnType<typeof Bun.spawn>
  kill(): void
  /** Lines the child printed (the soak bench reads `rss <bytes>` samples out of this). */
  readonly lines: string[]
}

export async function spawnServer(env: Record<string, string>): Promise<SpawnedServer> {
  const runtime = Bun.env.OPS_RUNTIME ?? "bun"
  const file = new URL("./_serve.ts", import.meta.url).pathname
  const command =
    runtime === "workers"
      ? [
          "node",
          new URL("../../node_modules/wrangler/bin/wrangler.js", import.meta.url).pathname,
          "dev",
          "--config",
          new URL("./worker.wrangler.jsonc", import.meta.url).pathname,
          "--local",
          "--ip",
          "127.0.0.1",
          "--port",
          "0",
          "--show-interactive-dev-session",
          "false",
        ]
      : runtime === "bun"
        ? ["bun", file]
        : runtime === "deno"
          ? [
              "deno",
              "run",
              "--node-modules-dir=manual",
              "--allow-env",
              "--allow-net=127.0.0.1",
              file,
            ]
          : ["node", file]
  const proc = Bun.spawn(command, {
    stdout: "pipe",
    stderr: "inherit",
    env: { ...Bun.env, OPS_RUNTIME: runtime, PORT: "0", ...env },
  })
  const lines: string[] = []
  let resolveReady: ((port: number) => void) | undefined
  const ready = new Promise<number>((resolve) => {
    resolveReady = resolve
  })
  ;(async () => {
    const decoder = new TextDecoder()
    let buf = ""
    for await (const chunk of proc.stdout) {
      buf += decoder.decode(chunk, { stream: true })
      let nl = buf.indexOf("\n")
      while (nl !== -1) {
        const line = Bun.stripANSI(buf.slice(0, nl)).trim()
        buf = buf.slice(nl + 1)
        if (line.length > 0) lines.push(line)
        const m =
          runtime === "workers"
            ? line.match(/Ready on http:\/\/127\.0\.0\.1:(\d+)/)
            : line.match(/^ready (\d+)$/)
        if (m) resolveReady?.(Number(m[1]))
        nl = buf.indexOf("\n")
      }
    }
  })()
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const port = await Promise.race([
      ready,
      proc.exited.then((status) => {
        throw new Error(
          `Ops benchmark's ${runtime} server exited before readiness (status ${status})`,
        )
      }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error(`Ops benchmark's ${runtime} server did not become ready`)),
          30_000,
        )
      }),
    ])
    return { port, proc, lines, kill: () => proc.kill() }
  } catch (error) {
    proc.kill()
    throw error
  } finally {
    clearTimeout(timeout)
  }
}
