import { describe, expect, test } from "bun:test"
import { join, resolve } from "node:path"
import { buildSandboxedSpawn, buildSeatbeltProfile } from "../src/sandbox.ts"

describe("buildSandboxedSpawn", () => {
  const cwd = resolve("/repo")
  const workerDir = resolve("/app")
  const modulePath = join(cwd, ".nifra", "extensions", "ext.ts")
  const base = {
    argv: [resolve("/usr/local/bin/bun"), join(workerDir, "worker.ts"), modulePath, cwd],
    cwd,
    modulePath,
    env: {
      PATH: "/usr/bin:/bin",
      AWS_SECRET_ACCESS_KEY: "must-not-leak",
      NIFRA_EXTENSION_TOKEN: "tok-123",
      NIFRA_EXTENSION_MAX_MESSAGE_BYTES: "262144",
      NIFRA_EXTENSION_EXPOSE_ERROR_STACKS: "0",
    },
  }

  test("builds hardened container command with --network=none, read-only root, and filtered env", () => {
    const spec = buildSandboxedSpawn({ kind: "container", image: "oven/bun:1.3-alpine" }, base)
    expect(spec.command[0]).toBe("docker")
    expect(spec.command).toContain("--network=none")
    expect(spec.command).toContain("--interactive")
    expect(spec.command).toContain("--read-only")
    expect(spec.command).toContain("--cap-drop=ALL")
    expect(spec.command).toContain("--security-opt=no-new-privileges:true")
    expect(spec.command).toContain("--memory=256m")
    expect(spec.command).toContain("--cpus=1")
    expect(spec.command).toContain("--pids-limit=64")
    expect(spec.command).toContain(`type=bind,source=${cwd},target=/workspace,readonly`)
    expect(spec.command).toContain(`type=bind,source=${workerDir},target=/nifra-worker,readonly`)
    expect(spec.command.slice(-4)).toEqual([
      "/nifra-worker/worker.ts",
      "/workspace/.nifra/extensions/ext.ts",
      "/workspace",
      "--stdio",
    ])
    expect(spec.command).not.toContain("PATH")
    expect(spec.env.NIFRA_EXTENSION_TOKEN).toBe("tok-123")
    expect(spec.env.AWS_SECRET_ACCESS_KEY).toBeUndefined()
  })

  test("names each container and says how to force-remove it", () => {
    const profile = { kind: "container", runtime: "podman", image: "oven/bun:1" } as const
    const first = buildSandboxedSpawn(profile, base)
    const name = first.command.find((arg) => arg.startsWith("--name="))?.slice("--name=".length)
    expect(name).toStartWith("nifra-extension-")
    expect(first.stop).toEqual(["podman", "rm", "--force", name ?? ""])
    expect(buildSandboxedSpawn(profile, base).stop).not.toEqual(first.stop)
  })

  test("supports podman, custom resource limits, rw mount, and allowEnv", () => {
    const spec = buildSandboxedSpawn(
      {
        kind: "container",
        runtime: "podman",
        image: "oven/bun:1.3-alpine",
        network: "bridge",
        readOnlyWorkspace: false,
        memoryLimit: "512m",
        cpuLimit: "0.5",
        pidsLimit: 32,
        allowEnv: ["PATH"],
      },
      base,
    )
    expect(spec.command[0]).toBe("podman")
    expect(spec.command).toContain("--network=bridge")
    expect(spec.command).toContain("--memory=512m")
    expect(spec.command).toContain("--cpus=0.5")
    expect(spec.command).toContain("--pids-limit=32")
    expect(spec.command).toContain(`type=bind,source=${cwd},target=/workspace`)
    const envFlag = spec.command.indexOf("PATH")
    expect(envFlag).toBeGreaterThan(0)
    expect(spec.command[envFlag - 1]).toBe("-e")
    expect(envFlag).toBeLessThan(spec.command.indexOf("oven/bun:1.3-alpine"))
    expect(spec.env.PATH).toBe("/usr/bin:/bin")
  })

  test("rejects invalid container options", () => {
    expect(() => buildSandboxedSpawn({ kind: "container", image: "bad image!" }, base)).toThrow(
      "invalid container image",
    )
    expect(() =>
      buildSandboxedSpawn({ kind: "container", image: "oven/bun:1.3", memoryLimit: "lots" }, base),
    ).toThrow("invalid memoryLimit")
    expect(() =>
      buildSandboxedSpawn({ kind: "container", image: "oven/bun:1.3", pidsLimit: 0 }, base),
    ).toThrow(RangeError)
    expect(() =>
      buildSandboxedSpawn(
        { kind: "container", image: "oven/bun:1.3", allowEnv: ["BAD-NAME"] },
        base,
      ),
    ).toThrow("invalid environment variable")
    for (const memoryLimit of ["0", "0m", "00G"]) {
      expect(() =>
        buildSandboxedSpawn({ kind: "container", image: "oven/bun:1.3", memoryLimit }, base),
      ).toThrow("invalid memoryLimit")
    }
    for (const cpuLimit of ["0", "0.0", "00.00"]) {
      expect(() =>
        buildSandboxedSpawn({ kind: "container", image: "oven/bun:1.3", cpuLimit }, base),
      ).toThrow("invalid cpuLimit")
    }
    expect(() =>
      buildSandboxedSpawn(
        { kind: "container", image: "oven/bun:1.3", allowEnv: ["DOCKER_CONTEXT"] },
        base,
      ),
    ).toThrow("reserved for the container launcher")
  })

  test("builds macOS seatbelt sandbox-exec invocation denying network and workspace writes by default", () => {
    const profile = buildSeatbeltProfile({ kind: "macos-seatbelt" }, cwd)
    const scratchDir = resolve("/private/tmp/nifra-test-worker")
    const extraPath = resolve("/opt/homebrew")
    expect(profile).toContain("(deny default)")
    expect(profile).toContain(`(allow file-read* (subpath ${JSON.stringify(cwd)}))`)
    expect(profile).toContain(`(deny file-write* (subpath ${JSON.stringify(cwd)}))`)
    expect(profile).not.toContain("(allow network")
    expect(profile).not.toContain("mach-lookup")
    expect(profile).not.toContain('(subpath "/private/tmp")')
    expect(profile).not.toContain('(subpath "/tmp")')

    const spec = buildSandboxedSpawn(
      {
        kind: "macos-seatbelt",
        allowWorkspaceWrite: true,
        allowNetwork: true,
        allowReadPaths: [extraPath],
      },
      { ...base, scratchDir },
    )
    expect(spec.command[0]).toBe("sandbox-exec")
    expect(spec.command[1]).toBe("-p")
    expect(spec.command[2]).toContain(`(allow file-write* (subpath ${JSON.stringify(cwd)}))`)
    expect(spec.command[2]).toContain("(allow network-outbound (remote ip))")
    // A blanket rule would also open local daemon sockets.
    expect(spec.command[2]).not.toContain("(allow network*)")
    expect(spec.command[2]).not.toContain("mach-lookup")
    expect(spec.command[2]).toContain(`(allow file-read* (subpath ${JSON.stringify(extraPath)}))`)
    expect(spec.command[2]).toContain(
      `(allow file-read* file-write* (subpath ${JSON.stringify(scratchDir)}))`,
    )
    expect(spec.env.TMPDIR).toBe(scratchDir)
    expect(spec.command.at(-1)).toBe("--stdio")
  })

  test("supports custom sandbox wrappers and rejects empty command", () => {
    const spec = buildSandboxedSpawn(
      {
        kind: "custom",
        wrap: ({ argv }) => ["bwrap", "--unshare-net", "--", ...argv],
      },
      base,
    )
    expect(spec.command.slice(0, 3)).toEqual(["bwrap", "--unshare-net", "--"])
    expect(spec.command.at(-1)).toBe("--stdio")
    expect(() => buildSandboxedSpawn({ kind: "custom", wrap: () => [] }, base)).toThrow(
      "non-empty command array",
    )
  })
})
