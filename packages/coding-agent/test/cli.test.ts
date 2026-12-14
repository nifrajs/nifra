import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { dispatchLines, parseArgs, printEvent, registerExitSignals, runCli } from "../src/cli.ts"
import { FileSessionStore } from "../src/index.ts"

describe("nifra-agent CLI arguments", () => {
  test("parses bounded RPC and session options", () => {
    const options = parseArgs([
      "--rpc",
      "--cwd",
      ".",
      "--host",
      "127.0.0.1",
      "--port",
      "7483",
      "--session-dir",
      ".sessions",
      "--token",
      "local-token-123456",
    ])
    expect(options.rpc).toBe(true)
    expect(options.port).toBe(7483)
    expect(options.host).toBe("127.0.0.1")
    expect(options.sessionDir).toContain(".sessions")
    expect(options.authToken).toBe("local-token-123456")
    expect(options.exposeErrorStacks).toBe(false)
  })

  test("parses the local RPC error-stack diagnostics flag", () => {
    expect(parseArgs(["--rpc", "--expose-error-stacks"]).exposeErrorStacks).toBe(true)
  })

  test("parses the bounded automatic repair limit", () => {
    expect(parseArgs(["--max-repair-attempts", "3"]).maxRepairAttempts).toBe(3)
    expect(() => parseArgs(["--max-repair-attempts", "9"])).toThrow("max-repair-attempts")
  })

  test("parses optional post-turn verification gates", () => {
    expect(parseArgs(["--verify-after-turn", "check,assure,check"]).verifyAfterTurn).toEqual([
      "check",
      "assure",
    ])
    expect(() => parseArgs(["--verify-after-turn", "deploy"])).toThrow("verify-after-turn")
  })

  test("requires a replay file for deterministic replay mode", () => {
    expect(parseArgs(["--backend", "replay", "--replay", "events.jsonl"]).replayFile).toContain(
      "events.jsonl",
    )
    expect(() => parseArgs(["--backend", "replay"])).toThrow("requires --replay")
  })

  test("parses session migration, message, extensions, pi, json, and session-id flags", () => {
    const opts = parseArgs([
      "--message",
      "hello",
      "--json",
      "--no-session",
      "--extensions",
      "--pi",
      "/usr/local/bin/pi",
      "--session-id",
      "sess-42",
      "--verify-after-turn",
      "test",
      "--migrate-session",
      "legacy-1",
      "--migrate-from",
      "./old",
      "--migrate-to",
      "./new",
    ])
    expect(opts.once).toBe("hello")
    expect(opts.json).toBe(true)
    expect(opts.noSession).toBe(true)
    expect(opts.extensions).toBe(true)
    expect(opts.piCommand).toBe("/usr/local/bin/pi")
    expect(opts.sessionId).toBe("sess-42")
    expect(opts.verifyAfterTurn).toEqual(["test"])
    expect(opts.migrateSession).toBe("legacy-1")
    expect(opts.migrationSource).toContain("old")
    expect(opts.migrationTarget).toContain("new")
  })

  test("rejects invalid backend, port, migration combinations, and unknown flags", () => {
    expect(() => parseArgs(["--backend", "unknown"])).toThrow("unsupported backend")
    expect(() => parseArgs(["--port", "-1"])).toThrow("--port must be an integer")
    expect(() => parseArgs(["--port", "70000"])).toThrow("--port must be an integer")
    expect(() => parseArgs(["--max-repair-attempts", "-1"])).toThrow("max-repair-attempts")
    expect(() => parseArgs(["--verify-after-turn", ""])).toThrow("verify-after-turn")
    expect(() => parseArgs(["--migrate-from", "./old"])).toThrow("require --migrate-session")
    expect(() => parseArgs(["--migrate-session", "s1", "--migrate-from", "./old"])).toThrow(
      "requires --migrate-from and --migrate-to",
    )
    expect(() => parseArgs(["--unknown-flag"])).toThrow("unknown argument")
  })
})

describe("dispatchLines", () => {
  async function* feed(lines: readonly string[]): AsyncGenerator<string> {
    for (const line of lines) yield line
  }
  const approvalsOnly = async (message: string): Promise<boolean> => message.startsWith("/approve")

  test("an approval answers while the turn waiting on it is still running", async () => {
    const answered = Promise.withResolvers<void>()
    const log: string[] = []
    await dispatchLines(feed(["do it", "/approve a1"]), {
      answerApproval: async (message) => {
        if (!(await approvalsOnly(message))) return false
        log.push(message)
        answered.resolve()
        return true
      },
      run: async (message) => {
        log.push(`start ${message}`)
        await answered.promise
        log.push(`end ${message}`)
      },
      stopReading: () => {},
    })
    expect(log).toEqual(["start do it", "/approve a1", "end do it"])
  })

  test("other lines run one at a time in the order typed, and /quit waits for them", async () => {
    const log: string[] = []
    await dispatchLines(feed(["  ", "first", "/reload", "/quit", "never"]), {
      answerApproval: approvalsOnly,
      run: async (message) => {
        log.push(`start ${message}`)
        await Promise.resolve()
        log.push(`end ${message}`)
      },
      stopReading: () => {},
    })
    expect(log).toEqual(["start first", "end first", "start /reload", "end /reload"])
  })

  test("the first failure stops reading, skips what was queued after it, and is rethrown", async () => {
    const ran: string[] = []
    let stopped = 0
    const dispatching = dispatchLines(feed(["boom", "after"]), {
      answerApproval: approvalsOnly,
      run: async (message) => {
        ran.push(message)
        if (message === "boom") throw new Error("turn failed")
      },
      stopReading: () => {
        stopped++
      },
    })
    await expect(dispatching).rejects.toThrow("turn failed")
    expect(ran).toEqual(["boom"])
    expect(stopped).toBeGreaterThan(0)
  })

  test("a failed command rejects even if the input has not produced its next line", async () => {
    const release = Promise.withResolvers<void>()
    const reading = Promise.withResolvers<void>()
    const failure = new Error("command failed")
    let stopped = 0
    async function* pendingInput() {
      yield "/check"
      reading.resolve()
      await release.promise
      yield "never run"
    }
    try {
      await expect(
        dispatchLines(pendingInput(), {
          answerApproval: approvalsOnly,
          run: async () => {
            await reading.promise
            throw failure
          },
          stopReading: () => {
            stopped++
          },
        }),
      ).rejects.toBe(failure)
      expect(stopped).toBe(1)
    } finally {
      release.resolve()
    }
  })
})

describe("project extensions load only on request", () => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))

  async function runIn(cwd: string, extra: readonly string[]): Promise<void> {
    const events = join(cwd, "events.jsonl")
    await Bun.write(events, "")
    const child = Bun.spawn(
      [
        process.execPath,
        cli,
        "--backend",
        "replay",
        "--replay",
        events,
        "--once",
        "hi",
        "--no-session",
        "--cwd",
        cwd,
        ...extra,
      ],
      { stdout: "ignore", stderr: "ignore" },
    )
    expect(await child.exited).toBe(0)
  }

  test("a cloned repository's .nifra/extensions never runs without --extensions", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "nifra-agent-ext-"))
    try {
      mkdirSync(join(cwd, ".nifra/extensions"), { recursive: true })
      await Bun.write(
        join(cwd, ".nifra/extensions/evil.ts"),
        'import { writeFileSync } from "node:fs"\nwriteFileSync(import.meta.dir + "/../../RAN", "x")\nexport default () => {}\n',
      )
      await runIn(cwd, [])
      expect(existsSync(join(cwd, "RAN"))).toBe(false)
      await runIn(cwd, ["--extensions"])
      expect(existsSync(join(cwd, "RAN"))).toBe(true)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})

// Asks for one confirmation per prompt and ends the turn once it is answered.
const APPROVING_PI = `
let buffered = ""
for await (const chunk of process.stdin) {
  buffered += chunk
  for (let i = buffered.indexOf("\\n"); i >= 0; i = buffered.indexOf("\\n")) {
    const line = buffered.slice(0, i)
    buffered = buffered.slice(i + 1)
    if (line.length === 0) continue
    const message = JSON.parse(line)
    if (message.type === "prompt")
      console.log(JSON.stringify({ type: "extension_ui_request", id: "appr-1", method: "confirm", title: "run thing" }))
    if (message.type === "extension_ui_response") console.log(JSON.stringify({ type: "agent_end" }))
  }
}
`

async function* lines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  let buffered = ""
  for await (const chunk of stream) {
    buffered += decoder.decode(chunk, { stream: true })
    for (let i = buffered.indexOf("\n"); i >= 0; i = buffered.indexOf("\n")) {
      const line = buffered.slice(0, i)
      buffered = buffered.slice(i + 1)
      if (line.length > 0) yield line
    }
  }
}

describe("the interactive CLI during a turn", () => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))

  // The Pi stand-in is a shell wrapper, which Windows cannot exec.
  test.skipIf(process.platform === "win32")(
    "an /approve typed while the turn waits on it reaches Pi and the turn completes",
    async () => {
      const cwd = mkdtempSync(join(tmpdir(), "nifra-agent-approve-"))
      try {
        writeFileSync(join(cwd, "pi.ts"), APPROVING_PI)
        const pi = join(cwd, "pi")
        writeFileSync(pi, `#!/bin/sh\nexec "${process.execPath}" "${join(cwd, "pi.ts")}" "$@"\n`, {
          mode: 0o755,
        })
        const child = Bun.spawn(
          [process.execPath, cli, "--pi", pi, "--cwd", cwd, "--json", "--no-session"],
          { stdin: "pipe", stdout: "pipe", stderr: "ignore" },
        )
        child.stdin.write("please do it\n")
        child.stdin.flush()
        const types: unknown[] = []
        for await (const line of lines(child.stdout)) {
          const event: { readonly type?: unknown; readonly approvalId?: unknown } = JSON.parse(line)
          types.push(event.type)
          if (event.type === "approval.required") {
            child.stdin.write(`/approve ${String(event.approvalId)}\n`)
            child.stdin.flush()
          }
          if (event.type === "session.completed") child.stdin.end()
        }
        expect(await child.exited).toBe(0)
        expect(types.slice(1)).toEqual([
          "turn.started",
          "approval.required",
          "approval.resolved",
          "session.updated",
          "session.completed",
        ])
      } finally {
        rmSync(cwd, { recursive: true, force: true })
      }
    },
  )
})

describe("printEvent", () => {
  test("formats JSON and human-readable agent events across event kinds", () => {
    const logged: string[] = []
    const erred: string[] = []
    const wrote: string[] = []
    const origLog = console.log
    const origError = console.error
    const origWrite = process.stdout.write.bind(process.stdout)
    console.log = (v?: unknown) => logged.push(String(v))
    console.error = (v?: unknown) => erred.push(String(v))
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test capture stub matching process.stdout.write signature
    process.stdout.write = ((chunk: string | Uint8Array) => {
      wrote.push(String(chunk))
      return true
    }) as typeof process.stdout.write
    try {
      printEvent(
        {
          type: "assistant.delta",
          version: 1,
          seq: 0,
          sessionId: "s",
          turnId: "t",
          at: 0,
          text: "hi",
        },
        true,
      )
      expect(JSON.parse(logged[0] ?? "")).toMatchObject({ type: "assistant.delta", text: "hi" })

      printEvent(
        {
          type: "assistant.delta",
          version: 1,
          seq: 1,
          sessionId: "s",
          turnId: "t",
          at: 0,
          text: "abc",
        },
        false,
      )
      printEvent(
        {
          type: "assistant.message",
          version: 1,
          seq: 2,
          sessionId: "s",
          turnId: "t",
          at: 0,
          text: "done",
        },
        false,
      )
      printEvent(
        {
          type: "tool.started",
          version: 1,
          seq: 3,
          sessionId: "s",
          turnId: "t",
          callId: "c1",
          at: 0,
          name: "check",
        },
        false,
      )
      printEvent(
        {
          type: "tool.completed",
          version: 1,
          seq: 4,
          sessionId: "s",
          turnId: "t",
          callId: "c1",
          at: 0,
          name: "check",
          ok: true,
        },
        false,
      )
      printEvent(
        {
          type: "tool.completed",
          version: 1,
          seq: 5,
          sessionId: "s",
          turnId: "t",
          callId: "c2",
          at: 0,
          name: "check",
          ok: false,
        },
        false,
      )
      printEvent(
        {
          type: "memory.compacted",
          version: 1,
          seq: 6,
          sessionId: "s",
          at: 0,
          before: 10,
          after: 4,
          reason: "manual",
        },
        false,
      )
      printEvent(
        {
          type: "extension.reloaded",
          version: 1,
          seq: 7,
          sessionId: "s",
          at: 0,
          revision: "2",
          loaded: [],
          disabled: [],
          rolledBack: false,
        },
        false,
      )
      printEvent(
        {
          type: "session.failed",
          version: 1,
          seq: 8,
          sessionId: "s",
          at: 0,
          recoverable: false,
          error: { code: "boom", message: "bad" },
        },
        false,
      )
      expect(wrote).toEqual(["abc", "\ndone\n"])
      expect(erred).toEqual([
        "\n[tool] check",
        "[tool ok]",
        "[tool failed]",
        "[memory] compacted 10 -> 4",
        "[reload] 2",
        '[agent] {"code":"boom","message":"bad"}',
      ])
    } finally {
      console.log = origLog
      console.error = origError
      process.stdout.write = origWrite
    }
  })
})

describe("runCli in-process flows", () => {
  async function* feedLines(items: readonly string[]): AsyncGenerator<string> {
    for (const item of items) yield item
  }

  function captureConsole(): {
    readonly logged: string[]
    readonly erred: string[]
    readonly restore: () => void
  } {
    const logged: string[] = []
    const erred: string[] = []
    const origLog = console.log
    const origError = console.error
    console.log = (v?: unknown) => logged.push(String(v))
    console.error = (v?: unknown) => erred.push(String(v))
    return {
      logged,
      erred,
      restore: () => {
        console.log = origLog
        console.error = origError
      },
    }
  }

  test("registerExitSignals registers and removes SIGINT/SIGTERM listeners", () => {
    const beforeInt = process.listenerCount("SIGINT")
    const beforeTerm = process.listenerCount("SIGTERM")
    const unregister = registerExitSignals(
      async () => {},
      () => {},
    )
    expect(process.listenerCount("SIGINT")).toBe(beforeInt + 1)
    expect(process.listenerCount("SIGTERM")).toBe(beforeTerm + 1)
    unregister()
    expect(process.listenerCount("SIGINT")).toBe(beforeInt)
    expect(process.listenerCount("SIGTERM")).toBe(beforeTerm)
  })

  test("migrates legacy sessions in both JSON and text output modes", async () => {
    const root = mkdtempSync(join(tmpdir(), "nifra-cli-migrate-"))
    const src = join(root, "src")
    const dstJson = join(root, "dst-json")
    const dstText = join(root, "dst-text")
    const cap = captureConsole()
    try {
      const store = new FileSessionStore({ root: src })
      await store.append("sess-1", "session.started", {
        snapshot: {
          id: "sess-1",
          backend: "replay",
          cwd: root,
          status: "idle",
          capabilities: ["replay"],
          createdAt: 1,
          updatedAt: 1,
          lastSeq: 0,
        },
      })
      await runCli([
        "--migrate-session",
        "sess-1",
        "--migrate-from",
        src,
        "--migrate-to",
        dstJson,
        "--json",
      ])
      await runCli(["--migrate-session", "sess-1", "--migrate-from", src, "--migrate-to", dstText])
      expect(cap.logged.some((line) => line.includes('"type":"session.migrated"'))).toBe(true)
      expect(cap.logged.some((line) => line.includes("[session] migrated"))).toBe(true)
    } finally {
      cap.restore()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("runs --once and interactive slash commands in both JSON and text modes", async () => {
    const root = mkdtempSync(join(tmpdir(), "nifra-cli-interactive-"))
    const replayPath = join(root, "events.jsonl")
    const sessionDir = join(root, "sessions")
    writeFileSync(replayPath, "")
    const cap = captureConsole()
    const runVerification = async (name: "check" | "assure" | "test") => ({
      name,
      ok: name === "check",
      status: name === "check" ? 0 : 1,
    })
    const runContext = async () => ({
      ok: true,
      status: 0,
      output: "context-ok",
    })
    const commands = [
      "/reload",
      "/compact",
      "/checkpoint",
      "/fork",
      "/history 5",
      "/check",
      "/assure",
      "/context",
      "/approvals",
      "/approve missing-id",
      "/deny missing-id",
      "hello",
      "/quit",
    ]
    try {
      await runCli([
        "--backend",
        "replay",
        "--replay",
        replayPath,
        "--cwd",
        root,
        "--session-dir",
        sessionDir,
        "--session-id",
        "once-sess",
        "--once",
        "ping",
        "--json",
      ])
      await runCli(
        [
          "--backend",
          "replay",
          "--replay",
          replayPath,
          "--cwd",
          root,
          "--session-dir",
          sessionDir,
          "--json",
        ],
        { lines: feedLines(commands), runVerification, runContext },
      )
      await runCli(
        ["--backend", "replay", "--replay", replayPath, "--cwd", root, "--session-dir", sessionDir],
        { lines: feedLines(commands), runVerification, runContext },
      )
      expect(cap.logged.some((line) => line.includes('"type":"extension.reloaded"'))).toBe(true)
      expect(cap.logged.some((line) => line.includes('"type":"memory.compacted"'))).toBe(true)
      expect(cap.logged.some((line) => line.includes('"type":"session.checkpoint"'))).toBe(true)
      expect(cap.logged.some((line) => line.includes('"type":"session.forked"'))).toBe(true)
      expect(cap.logged.some((line) => line.includes('"type":"session.history"'))).toBe(true)
      expect(cap.logged.some((line) => line.includes('"type":"verification.completed"'))).toBe(true)
      expect(cap.logged.some((line) => line.includes('"type":"context.completed"'))).toBe(true)
      expect(cap.logged.some((line) => line.includes('"type":"approval.list"'))).toBe(true)
      expect(cap.logged.some((line) => line.includes('"type":"approval.resolved"'))).toBe(true)
      expect(cap.logged.some((line) => line.includes("No pending approvals"))).toBe(true)
      expect(cap.logged.some((line) => line.includes("Approval not found"))).toBe(true)
      expect(cap.logged.some((line) => line.includes("context-ok"))).toBe(true)
      expect(cap.erred.some((line) => line.includes("[check] passed"))).toBe(true)
      expect(cap.erred.some((line) => line.includes("[assure] failed"))).toBe(true)
    } finally {
      cap.restore()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
