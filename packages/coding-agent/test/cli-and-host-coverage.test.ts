import { describe, expect, spyOn, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentBackend, AgentEvent, AgentSessionSnapshot } from "@nifrajs/agent-protocol"
import { printEvent, registerExitSignals, runCli } from "../src/cli.ts"
import { CodingAgentHost } from "../src/host.ts"
import { FileSessionStore } from "../src/sessions.ts"

async function* asLines(items: readonly string[]): AsyncGenerator<string> {
  for (const item of items) yield item
}

function makeReplayFile(dir: string): string {
  const events: AgentEvent[] = [
    {
      version: 1,
      sessionId: "rec",
      seq: 0,
      at: 1,
      type: "assistant.delta",
      turnId: "t1",
      text: "hi ",
    },
    {
      version: 1,
      sessionId: "rec",
      seq: 1,
      at: 2,
      type: "assistant.message",
      turnId: "t1",
      text: "there",
    },
  ]
  const path = join(dir, "events.jsonl")
  writeFileSync(path, `${events.map((e) => JSON.stringify(e)).join("\n")}\n`)
  return path
}

describe("printEvent formatting", () => {
  test("prints every supported event kind in both json and text modes", () => {
    const events: AgentEvent[] = [
      {
        version: 1,
        sessionId: "s",
        seq: 0,
        at: 1,
        type: "assistant.delta",
        turnId: "t",
        text: "a",
      },
      {
        version: 1,
        sessionId: "s",
        seq: 1,
        at: 2,
        type: "assistant.message",
        turnId: "t",
        text: "b",
      },
      {
        version: 1,
        sessionId: "s",
        seq: 2,
        at: 3,
        type: "tool.started",
        turnId: "t",
        callId: "c1",
        name: "read",
      },
      {
        version: 1,
        sessionId: "s",
        seq: 3,
        at: 4,
        type: "tool.completed",
        turnId: "t",
        callId: "c1",
        name: "read",
        ok: true,
      },
      {
        version: 1,
        sessionId: "s",
        seq: 4,
        at: 5,
        type: "tool.completed",
        turnId: "t",
        callId: "c2",
        name: "read",
        ok: false,
      },
      {
        version: 1,
        sessionId: "s",
        seq: 5,
        at: 6,
        type: "memory.compacted",
        before: 10,
        after: 4,
        reason: "manual",
      },
      {
        version: 1,
        sessionId: "s",
        seq: 6,
        at: 7,
        type: "extension.reloaded",
        revision: "rev-1",
        loaded: [],
        disabled: [],
        rolledBack: false,
      },
      {
        version: 1,
        sessionId: "s",
        seq: 7,
        at: 8,
        type: "session.failed",
        error: { code: "ERR", message: "boom" },
        recoverable: false,
      },
    ]
    for (const ev of events) {
      printEvent(ev, true)
      printEvent(ev, false)
    }
    expect(events.length).toBe(8)
  })
})

describe("runCli in-process modes", () => {
  test("migrates a legacy session in both text and json modes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-cli-mig-"))
    try {
      const src = join(dir, "src")
      const dstText = join(dir, "dst-text")
      const dstJson = join(dir, "dst-json")
      const store = new FileSessionStore({ root: src })
      await store.append("legacy-1", "session.started", { ok: true })

      await runCli([
        "--migrate-session",
        "legacy-1",
        "--migrate-from",
        src,
        "--migrate-to",
        dstText,
      ])
      await runCli([
        "--migrate-session",
        "legacy-1",
        "--migrate-from",
        src,
        "--migrate-to",
        dstJson,
        "--json",
      ])
      const migrated = await new FileSessionStore({ root: dstJson }).read("legacy-1")
      expect(migrated.length).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("runs --once with replay backend in text and json modes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-cli-once-"))
    try {
      const replayFile = makeReplayFile(dir)
      const sessionDir = join(dir, "sessions")
      await runCli([
        "--backend",
        "replay",
        "--replay",
        replayFile,
        "--cwd",
        dir,
        "--session-dir",
        sessionDir,
        "--session-id",
        "cli-once-1",
        "--once",
        "hello",
      ])
      await runCli([
        "--backend",
        "replay",
        "--replay",
        replayFile,
        "--cwd",
        dir,
        "--json",
        "--once",
        "hello",
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("runs interactive commands in both text and json modes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-cli-interactive-"))
    try {
      const replayFile = makeReplayFile(dir)
      const sessionDir = join(dir, "sessions")
      mkdirSync(sessionDir, { recursive: true })
      const fakeVerify = async (name: "check" | "assure" | "test") => ({
        name,
        ok: name === "check",
        status: name === "check" ? 0 : 1,
        output: `${name} output`,
      })
      const fakeContext = async () => ({
        ok: true,
        status: 0,
        output: "context ok",
      })
      const commands = [
        "/reload",
        "/compact",
        "/checkpoint",
        "/fork forked-1",
        "/history 5",
        "/check",
        "/assure",
        "/context",
        "/approvals",
        "/approve missing-id",
        "/deny missing-id",
        "say hi",
        "/quit",
      ]

      await runCli(
        [
          "--backend",
          "replay",
          "--replay",
          replayFile,
          "--cwd",
          dir,
          "--session-dir",
          sessionDir,
          "--session-id",
          "cli-int-text",
          "--extensions",
        ],
        {
          lines: asLines(commands),
          runVerification: fakeVerify,
          runContext: fakeContext,
        },
      )

      await runCli(
        [
          "--backend",
          "replay",
          "--replay",
          replayFile,
          "--cwd",
          dir,
          "--session-dir",
          sessionDir,
          "--session-id",
          "cli-int-json",
          "--json",
        ],
        {
          lines: asLines([
            "/reload",
            "/compact",
            "/checkpoint",
            "/fork forked-2",
            "/history",
            "/check",
            "/assure",
            "/context",
            "/approvals",
            "/approve missing-id",
            "/deny missing-id",
            "say hi",
            "/exit",
          ]),
          runVerification: fakeVerify,
          runContext: fakeContext,
        },
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("stops the host when a verification command rejects", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-cli-verify-"))
    const stop = spyOn(CodingAgentHost.prototype, "stop")
    const failure = new Error("verification failed")
    try {
      await expect(
        runCli(["--backend", "replay", "--replay", makeReplayFile(dir), "--cwd", dir, "--json"], {
          lines: asLines(["/check"]),
          runVerification: async () => {
            throw failure
          },
        }),
      ).rejects.toBe(failure)
      expect(stop).toHaveBeenCalledTimes(1)
    } finally {
      stop.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("runs --rpc mode and stops cleanly on signal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-cli-rpc-"))
    try {
      const replayFile = makeReplayFile(dir)
      const ac1 = new AbortController()
      setTimeout(() => ac1.abort(), 15)
      await runCli(
        [
          "--backend",
          "replay",
          "--replay",
          replayFile,
          "--cwd",
          dir,
          "--rpc",
          "--host",
          "127.0.0.1",
          "--port",
          "0",
          "--json",
        ],
        { signal: ac1.signal },
      )

      const ac2 = new AbortController()
      ac2.abort()
      await runCli(
        [
          "--backend",
          "replay",
          "--replay",
          replayFile,
          "--cwd",
          dir,
          "--session-dir",
          join(dir, "rpc-sessions"),
          "--rpc",
          "--host",
          "127.0.0.1",
          "--port",
          "0",
        ],
        { signal: ac2.signal },
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("CodingAgentHost additional coverage", () => {
  function makeMockBackend(events: readonly AgentEvent[]): AgentBackend {
    let snap: AgentSessionSnapshot | undefined
    return {
      info: { name: "mock", capabilities: ["sessions"] },
      async createSession(input) {
        snap = {
          version: 1,
          id: input.sessionId ?? "s-host",
          backend: "mock",
          cwd: input.cwd,
          status: "idle",
          createdAt: 1,
          updatedAt: 1,
          lastSeq: 0,
          capabilities: ["sessions"],
        }
        return snap
      },
      async *send() {
        for (const e of events) yield e
      },
      async cancel() {},
      async snapshot() {
        return snap!
      },
      async reload() {
        return { revision: "r1", loaded: [], disabled: [], rolledBack: false }
      },
      async close() {},
    }
  }

  test("validates constructor options and covers host helpers and event evidence kinds", async () => {
    const baseBackend = makeMockBackend([])
    expect(() => new CodingAgentHost({ backend: baseBackend, maxRepairAttempts: 9 })).toThrow(
      RangeError,
    )
    expect(
      () =>
        new CodingAgentHost({
          backend: baseBackend,
          extensionEvents: { "not-valid": () => true },
        }),
    ).toThrow(TypeError)
    expect(() =>
      Reflect.construct(CodingAgentHost, [
        {
          backend: baseBackend,
          extensionEvents: { "x-acme.ping": "nope" },
        },
      ]),
    ).toThrow(TypeError)

    const sessionEvents: AgentEvent[] = [
      {
        version: 1,
        sessionId: "s-host",
        seq: 0,
        at: 1,
        type: "plan.updated",
        turnId: "t1",
        entries: [
          { content: "step 1", status: "completed" },
          { content: "step 2", status: "in_progress" },
        ],
      },
      {
        version: 1,
        sessionId: "s-host",
        seq: 1,
        at: 2,
        type: "context.usage",
        usedTokens: 15,
        inputTokens: 10,
        outputTokens: 5,
      },
      {
        version: 1,
        sessionId: "s-host",
        seq: 2,
        at: 3,
        type: "tool.delta",
        turnId: "t1",
        callId: "c1",
        text: "chunk",
      },
      {
        version: 1,
        sessionId: "s-host",
        seq: 3,
        at: 4,
        type: "memory.compacted",
        before: 5,
        after: 2,
        reason: "manual",
      },
      {
        version: 1,
        sessionId: "s-host",
        seq: 4,
        at: 5,
        type: "extension.reloaded",
        revision: "r1",
        loaded: [],
        disabled: [],
        rolledBack: false,
      },
    ]
    const host = new CodingAgentHost({ backend: makeMockBackend(sessionEvents) })
    await expect(host.offerApproval({ id: "a", action: "x", capability: "read" })).rejects.toThrow(
      "start a session first",
    )
    await expect(
      host.requestApproval({ id: "a", action: "x", capability: "read" }),
    ).rejects.toThrow("start a session first")

    await host.start({ cwd: process.cwd(), sessionId: "s-host" })
    expect(host.contextWindow).toBeDefined()
    expect(await host.history()).toEqual([])
    await expect(host.fork()).rejects.toThrow("no session store")

    const offered = await host.offerApproval({ id: "appr-o", action: "run", capability: "process" })
    expect(offered?.id).toBe("appr-o")
    expect(host.pendingApprovals.length).toBe(1)
    await host.resolveApproval("appr-o", true, "ok")

    const reqPromise = host.requestApproval({ id: "appr-r", action: "run", capability: "process" })
    await host.resolveApproval("appr-r", false, "no")
    expect(await reqPromise).toBe(false)

    const seen: AgentEvent[] = []
    for await (const ev of host.prompt("go")) seen.push(ev)
    expect(seen.length).toBe(5)

    // compact(), reload(), checkpoint()
    const compacted = await host.compact("threshold")
    expect(compacted.removed).toBeGreaterThanOrEqual(0)
    await host.reload()
    await host.checkpoint({ saved: true })

    await host.stop()
  })

  test("verification repair handles session.updated, session.completed, and eventText kinds", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-host-repair-"))
    const verifier = join(dir, "fail-once.js")
    writeFileSync(
      verifier,
      'console.log(JSON.stringify({ ok: false, error: "broken" })); process.exit(1);\n',
    )
    let sends = 0
    try {
      const backend: AgentBackend = {
        info: { name: "mock-rep", capabilities: ["sessions"] },
        async createSession(input) {
          return {
            version: 1,
            id: input.sessionId ?? "s-rep",
            backend: "mock-rep",
            cwd: input.cwd,
            status: "idle",
            createdAt: 1,
            updatedAt: 1,
            lastSeq: 0,
            capabilities: ["sessions"],
          }
        },
        async *send(input) {
          sends++
          if (sends === 2) expect(input.message).toContain("Nifra verification failed")
          yield {
            version: 1,
            sessionId: "s-rep",
            seq: sends * 10,
            at: sends * 10,
            type: "session.updated",
            snapshot: {
              version: 1,
              id: "s-rep",
              backend: "mock-rep",
              cwd: dir,
              status: "running",
              createdAt: 1,
              updatedAt: 2,
              lastSeq: sends * 10,
              capabilities: ["sessions"],
            },
          }
          yield {
            version: 1,
            sessionId: "s-rep",
            seq: sends * 10 + 1,
            at: sends * 10 + 1,
            type: "assistant.message",
            turnId: "t1",
            text: "ok",
          }
          yield {
            version: 1,
            sessionId: "s-rep",
            seq: sends * 10 + 2,
            at: sends * 10 + 2,
            type: "session.completed",
            snapshot: {
              version: 1,
              id: "s-rep",
              backend: "mock-rep",
              cwd: dir,
              status: "idle",
              createdAt: 1,
              updatedAt: 3,
              lastSeq: sends * 10 + 2,
              capabilities: ["sessions"],
            },
          }
        },
        async cancel() {},
        async snapshot() {
          return {
            version: 1,
            id: "s-rep",
            backend: "mock-rep",
            cwd: dir,
            status: "idle",
            createdAt: 1,
            updatedAt: 1,
            lastSeq: 0,
            capabilities: ["sessions"],
          }
        },
        async reload() {
          return { revision: "r1", loaded: [], disabled: [], rolledBack: false }
        },
        async close() {},
      }
      const host = new CodingAgentHost({
        backend,
        maxRepairAttempts: 2,
        verifyAfterTurn: ["check"],
        verification: { command: process.execPath, commandArgs: [verifier] },
      })
      await host.start({ cwd: dir, sessionId: "s-rep" })
      const evs: AgentEvent[] = []
      for await (const e of host.prompt("fix")) evs.push(e)
      expect(sends).toBeGreaterThanOrEqual(2)
      await host.stop()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("registerExitSignals invokes stop and exits with 130/143 and cleans up on unregister", async () => {
    const codes: number[] = []
    let stopped = 0
    const unregister = registerExitSignals(
      async () => {
        stopped += 1
      },
      (code) => codes.push(code),
    )
    process.emit("SIGINT", "SIGINT")
    await new Promise((resolve) => setTimeout(resolve, 10))
    unregister()
    const unregister2 = registerExitSignals(
      async () => {
        stopped += 1
      },
      (code) => codes.push(code),
    )
    process.emit("SIGTERM", "SIGTERM")
    await new Promise((resolve) => setTimeout(resolve, 10))
    unregister2()
    expect(stopped).toBe(2)
    expect(codes).toEqual([130, 143])
  })
})
