import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import * as fs from "node:fs"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { IsolatedExtensionWorker, type IsolatedExtensionWorkerOptions } from "../src/isolated.ts"

let root = ""

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "nifra-isolated-")))
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

async function moduleFile(name: string, source: string): Promise<string> {
  const path = join(root, name)
  await writeFile(path, source)
  return path
}

async function withWorker(
  options: Omit<IsolatedExtensionWorkerOptions, "cwd">,
  run: (worker: IsolatedExtensionWorker) => Promise<void>,
): Promise<void> {
  const worker = new IsolatedExtensionWorker({ cwd: root, ...options })
  try {
    await run(worker)
  } finally {
    await worker.close()
  }
}

const tools = `
export default ({ registerTool, registerCommand, on }) => {
  registerCommand("greet")
  on("turn.started")
  registerTool({ name: "echo", description: "Echo", execute: (input) => input })
  registerTool({ name: "hang", description: "Never answers", execute: () => new Promise(() => {}) })
  registerTool({ name: "env", description: "Read env", execute: (name) => process.env[name] ?? null })
}
`

describe("isolated extension worker options", () => {
  test("refuse a relative module, a small message cap and a module outside cwd", async () => {
    const path = await moduleFile("options.ts", tools)
    expect(() => new IsolatedExtensionWorker({ modulePath: "options.ts", cwd: root })).toThrow(
      "modulePath must be absolute",
    )
    expect(
      () => new IsolatedExtensionWorker({ modulePath: path, cwd: root, maxMessageBytes: 512 }),
    ).toThrow("maxMessageBytes must be at least 1024")
    const nested = join(root, "nested")
    await mkdir(nested, { recursive: true })
    expect(() => new IsolatedExtensionWorker({ modulePath: path, cwd: nested })).toThrow(
      "module escapes cwd",
    )
  })
})

describe("isolated extension worker registration", () => {
  test("rejects startup when Seatbelt profile construction fails", async () => {
    const modulePath = await moduleFile("invalid-seatbelt.ts", tools)
    await withWorker(
      { modulePath, sandbox: { kind: "macos-seatbelt", allowReadPaths: ["relative"] } },
      async (worker) => {
        await expect(worker.start()).rejects.toThrow("allowReadPaths entry must be absolute")
        await expect(worker.start()).rejects.toThrow("allowReadPaths entry must be absolute")
      },
    )
  })

  test("stops a worker that never becomes ready", async () => {
    const modulePath = await moduleFile(
      "not-ready.ts",
      "export default () => new Promise(() => {})",
    )
    const spawn = spyOn(Bun, "spawn")
    try {
      await withWorker({ modulePath, startTimeoutMs: 200 }, async (worker) => {
        await expect(worker.start()).rejects.toThrow("worker was not ready within 200ms")
        const result = spawn.mock.results[0]
        if (result?.type !== "return") throw new Error("expected worker subprocess")
        const timedOut = Symbol("child still running")
        expect(
          await Promise.race([result.value.exited, Bun.sleep(1000).then(() => timedOut)]),
        ).not.toBe(timedOut)
      })
    } finally {
      spawn.mockRestore()
    }
  })

  test("reports scratch removal failure on close and retries after it clears", async () => {
    const modulePath = await moduleFile("scratch-cleanup.ts", tools)
    const worker = new IsolatedExtensionWorker({
      cwd: root,
      modulePath,
      sandbox: { kind: "macos-seatbelt", allowReadPaths: ["relative"] },
    })
    const remove = spyOn(fs, "rmSync").mockImplementation(() => {
      throw new Error("scratch removal failed")
    })
    try {
      await expect(worker.start()).rejects.toThrow("allowReadPaths entry must be absolute")
      await expect(worker.close()).rejects.toThrow("scratch removal failed")
      expect(remove).toHaveBeenCalledTimes(2)
    } finally {
      remove.mockRestore()
      await worker.close()
    }
  })

  test("rejects HTTP readiness from a wrapper that drops the stdin flag", async () => {
    const modulePath = await moduleFile("wrong-transport.ts", tools)
    await withWorker(
      { modulePath, sandbox: { kind: "custom", wrap: ({ argv }) => argv.slice(0, -1) } },
      async (worker) => {
        await expect(worker.start()).rejects.toThrow("expected stdin readiness")
      },
    )
  })

  test("a sandbox wrapper can invoke tools over the worker pipes", async () => {
    const modulePath = await moduleFile("stdio.ts", tools)
    await withWorker(
      { modulePath, sandbox: { kind: "custom", wrap: ({ argv }) => argv } },
      async (worker) => {
        const inputs = ["first", "second", "a".repeat(128 * 1024)]
        expect(await Promise.all(inputs.map((input) => worker.invokeTool("echo", input)))).toEqual(
          inputs,
        )
      },
    )
  })

  test("bounds outstanding writes when concurrent tool inputs fill the pipe", async () => {
    const modulePath = await moduleFile("queued-input.ts", tools)
    await withWorker(
      { modulePath, sandbox: { kind: "custom", wrap: ({ argv }) => argv } },
      async (worker) => {
        await worker.start()
        const input = "a".repeat(192 * 1024)
        const first = worker.invokeTool("echo", input)
        const second = worker.invokeTool("echo", input)
        const third = worker.invokeTool("echo", input)
        await expect(third).rejects.toThrow("worker input queue is full")
        expect(await Promise.all([first, second])).toEqual([input, input])
        expect(await worker.invokeTool("echo", "after the queue drains")).toBe(
          "after the queue drains",
        )
      },
    )
  })

  test("records commands and events next to tools", async () => {
    await withWorker({ modulePath: await moduleFile("register.ts", tools) }, async (worker) => {
      const snapshot = await worker.start()
      expect(snapshot.tools.map((tool) => tool.name)).toEqual(["echo", "hang", "env"])
      expect(snapshot.commands).toEqual(["greet"])
      expect(snapshot.events).toEqual(["turn.started"])
    })
  })

  test("a tool asking for an untrusted capability fails the start", async () => {
    const modulePath = await moduleFile(
      "untrusted.ts",
      `export default ({ registerTool }) => registerTool({ name: "fetch", description: "", capabilities: ["network"], execute: () => 1 })\n`,
    )
    await withWorker({ modulePath }, async (worker) => {
      await expect(worker.start()).rejects.toThrow("untrusted capability network")
    })
    await withWorker({ modulePath, trustedCapabilities: ["network"] }, async (worker) => {
      expect((await worker.start()).tools[0]?.capabilities).toEqual(["network"])
    })
  })

  test("a module that throws while loading fails the start with its message", async () => {
    const modulePath = await moduleFile(
      "throws.ts",
      `export default () => { throw new Error("cannot load the extension") }\n`,
    )
    await withWorker({ modulePath }, async (worker) => {
      await expect(worker.start()).rejects.toThrow("cannot load the extension")
    })
  })
})

describe("isolated extension worker output", () => {
  test("a line that is not JSON fails the start", async () => {
    const modulePath = await moduleFile(
      "garbage.ts",
      `export default () => { process.stdout.write("not json\\n"); return new Promise(() => {}) }\n`,
    )
    await withWorker({ modulePath }, async (worker) => {
      await expect(worker.start()).rejects.toThrow("worker emitted invalid JSON")
    })
  })

  test("a ready message without a valid port fails the start", async () => {
    const modulePath = await moduleFile(
      "bad-port.ts",
      `export default () => { process.stdout.write(JSON.stringify({ type: "ready", port: 0 }) + "\\n"); return new Promise(() => {}) }\n`,
    )
    await withWorker({ modulePath }, async (worker) => {
      await expect(worker.start()).rejects.toThrow("worker control endpoint is invalid")
    })
  })

  test("an unterminated line past twice the message cap fails the start", async () => {
    const modulePath = await moduleFile(
      "flood.ts",
      `export default () => { process.stdout.write("x".repeat(4096)); return new Promise(() => {}) }\n`,
    )
    await withWorker({ modulePath, maxMessageBytes: 1024 }, async (worker) => {
      await expect(worker.start()).rejects.toThrow("worker output exceeded limit")
    })
  })

  test("a result line for no pending call is ignored", async () => {
    const modulePath = await moduleFile(
      "stray.ts",
      `export default ({ registerTool }) => {
        process.stdout.write(JSON.stringify({ type: "result", id: "nobody" }) + "\\n")
        registerTool({ name: "echo", description: "Echo", execute: (input) => input })
      }\n`,
    )
    await withWorker({ modulePath }, async (worker) => {
      await worker.start()
      await expect(worker.invokeTool("echo", "still works")).resolves.toBe("still works")
    })
  })
})

describe("isolated extension worker calls", () => {
  test("an input over the message cap is refused before it is sent", async () => {
    await withWorker(
      { modulePath: await moduleFile("cap.ts", tools), maxMessageBytes: 1024 },
      async (worker) => {
        await worker.start()
        await expect(worker.invokeTool("echo", "x".repeat(2048))).rejects.toThrow(
          "message is too large",
        )
      },
    )
  })

  test("a call that outlives timeoutMs is rejected", async () => {
    await withWorker(
      { modulePath: await moduleFile("timeout.ts", tools), timeoutMs: 50 },
      async (worker) => {
        await worker.start()
        await expect(worker.invokeTool("hang", {})).rejects.toThrow("tool hang timed out")
      },
    )
  })

  test("closing the worker rejects the calls still waiting", async () => {
    const worker = new IsolatedExtensionWorker({
      modulePath: await moduleFile("close.ts", tools),
      cwd: root,
    })
    await worker.start()
    const outcome = worker.invokeTool("hang", {}).then(
      () => "resolved",
      (error: Error) => error.message,
    )
    // invokeTool registers the call once its own `await start()` settles: a macrotask is past that.
    await new Promise((resolve) => setImmediate(resolve))
    await worker.close()
    expect(await outcome).toBe("isolated extension worker closed")
  })
})

describe("isolated extension worker environment", () => {
  test("on Windows the worker keeps the Windows names", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")
    const systemRoot = process.env.SystemRoot
    process.env.SystemRoot = "C:\\Windows"
    try {
      await withWorker({ modulePath: await moduleFile("env.ts", tools) }, async (worker) => {
        Object.defineProperty(process, "platform", { value: "win32", configurable: true })
        // The environment is built when the worker spawns, inside start's synchronous part.
        const starting = worker.start()
        if (platform !== undefined) Object.defineProperty(process, "platform", platform)
        await starting
        await expect(worker.invokeTool("env", "SystemRoot")).resolves.toBe("C:\\Windows")
      })
    } finally {
      if (platform !== undefined) Object.defineProperty(process, "platform", platform)
      if (systemRoot === undefined) delete process.env.SystemRoot
      else process.env.SystemRoot = systemRoot
    }
  })
})

describe("a worker that will not cooperate", () => {
  const stubborn = `
export default ({ registerTool }) => {
  process.on("SIGTERM", () => {})
  setInterval(() => {}, 1000)
  registerTool({ name: "flood", description: "Never stops writing", execute: () => {
    const chunk = "x".repeat(1024)
    const pump = () => process.stdout.write(chunk, () => setImmediate(pump))
    pump()
    return new Promise(() => {})
  } })
}
`

  const child = (worker: IsolatedExtensionWorker): Bun.Subprocess => Reflect.get(worker, "process")

  test("is killed by close() when it ignores SIGTERM", async () => {
    const modulePath = await moduleFile("stubborn.ts", stubborn)
    const worker = new IsolatedExtensionWorker({ modulePath, cwd: root })
    await worker.start()
    await worker.close()
    expect(child(worker).exitCode !== null || child(worker).signalCode !== null).toBe(true)
  }, 15_000)

  test("is killed and no longer buffered once its output passes the limit", async () => {
    const modulePath = await moduleFile("flood.ts", stubborn)
    await withWorker({ modulePath, maxMessageBytes: 4096 }, async (worker) => {
      await expect(worker.invokeTool("flood", null)).rejects.toThrow("output exceeded limit")
      await child(worker).exited
      expect(Reflect.get(worker, "buffer")).toBe("")
      await expect(worker.invokeTool("flood", null)).rejects.toThrow("output exceeded limit")
    })
  }, 15_000)

  test("a container profile force-removes, and close() outlasts a stalled removal", async () => {
    const modulePath = await moduleFile("container.ts", stubborn)
    const spawn = Bun.spawn
    const removed: string[][] = []
    // No container runtime in tests: `run` becomes the worker itself and `rm` a no-op process.
    const fake = (command: string[], options: { readonly timeout?: number }) => {
      if (command[1] === "run") {
        const worker = join(import.meta.dir, "../src/isolated-worker.ts")
        return spawn([process.execPath, worker, modulePath, root, "--stdio"], options)
      }
      removed.push(command)
      // A runtime that never answers. Its deadline is shortened, and stays unset if none was given.
      return spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], {
        ...options,
        ...(options.timeout === undefined ? {} : { timeout: 200 }),
      })
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the worker calls only the array form, which `fake` covers
    const spy = spyOn(Bun, "spawn").mockImplementation(fake as typeof Bun.spawn)
    try {
      const sandbox = { kind: "container", image: "oven/bun:1" } as const
      const worker = new IsolatedExtensionWorker({ modulePath, cwd: root, sandbox })
      await worker.start()
      await worker.close()
      expect(removed).toHaveLength(1)
      expect(removed[0]?.slice(0, 3)).toEqual(["docker", "rm", "--force"])
    } finally {
      spy.mockRestore()
    }
  }, 15_000)

  test("on Windows a container is removed even when its client ends at once", async () => {
    const modulePath = await moduleFile("tools.ts", tools)
    const spawn = Bun.spawn
    const removed: string[][] = []
    const fake = (command: string[], options: object) => {
      if (command[1] === "run") {
        const worker = join(import.meta.dir, "../src/isolated-worker.ts")
        return spawn([process.execPath, worker, modulePath, root, "--stdio"], options)
      }
      removed.push(command)
      return spawn([process.execPath, "-e", ""], options)
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the worker calls only the array form, which `fake` covers
    const spy = spyOn(Bun, "spawn").mockImplementation(fake as typeof Bun.spawn)
    const platform = Object.getOwnPropertyDescriptor(process, "platform")
    try {
      const sandbox = { kind: "container", image: "oven/bun:1" } as const
      const worker = new IsolatedExtensionWorker({ modulePath, cwd: root, sandbox })
      await worker.start()
      Object.defineProperty(process, "platform", { value: "win32", configurable: true })
      // The platform is read inside close's synchronous part.
      const closing = worker.close()
      if (platform !== undefined) Object.defineProperty(process, "platform", platform)
      await closing
      expect(removed.map((command) => command.slice(0, 3))).toEqual([["docker", "rm", "--force"]])
    } finally {
      if (platform !== undefined) Object.defineProperty(process, "platform", platform)
      spy.mockRestore()
    }
  }, 15_000)

  test.skipIf(process.platform !== "darwin")(
    "under Seatbelt keeps Date working and cannot reach a local daemon socket",
    async () => {
      const socket = join(root, "d.sock")
      const server = Bun.serve({ unix: socket, fetch: () => new Response("reached") })
      const modulePath = await moduleFile(
        "seatbelt.ts",
        `export default ({ registerTool }) => {
  registerTool({ name: "probe", description: "", execute: async (unix) => ({
    year: new Date(0).getUTCFullYear() + String(new Date()).length * 0,
    socket: await fetch("http://localhost/", { unix }).then(() => "reached", () => "refused"),
  }) })
}`,
      )
      try {
        const sandbox = { kind: "macos-seatbelt", allowNetwork: true } as const
        await withWorker({ modulePath, sandbox }, async (worker) => {
          expect(await worker.invokeTool("probe", socket)).toEqual({
            year: 1970,
            socket: "refused",
          })
        })
      } finally {
        server.stop(true)
      }
    },
    15_000,
  )
})
