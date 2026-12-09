import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentEvent } from "@nifrajs/agent-protocol"
import {
  APPROVAL_NEVER_EXPIRES_AT,
  ApprovalManager,
  approvalRequestFromEvent,
  approvalResolvedEvent,
} from "../src/approvals.ts"
import { discoverExtensions, ExtensionHost, validateExtensionModule } from "../src/extensions.ts"
import { ReplayBackend, readReplayEvents } from "../src/replay.ts"
import {
  createVerificationRepairTask,
  isVerificationAvailable,
  runNifraReview,
  runNifraVerification,
} from "../src/verification.ts"

describe("approvals helpers and validation", () => {
  test("approvalRequestFromEvent projects event with default, custom, never, and invalid timeouts", () => {
    const event = {
      version: 1 as const,
      sessionId: "sess-1",
      seq: 1,
      at: 1_700_000_000_000,
      type: "approval.required" as const,
      turnId: "turn-1",
      approvalId: "appr-1",
      action: "run shell",
      capability: "process",
      reason: "needs build",
    }
    const def = approvalRequestFromEvent(event)
    expect(def.id).toBe("appr-1")
    expect(def.reason).toBe("needs build")
    expect(def.expiresAt).toBe(event.at + 5 * 60_000)

    const { reason: _omitted, ...eventNoReason } = event
    const never = approvalRequestFromEvent(eventNoReason, "never")
    expect(never.expiresAt).toBe(APPROVAL_NEVER_EXPIRES_AT)
    expect(never.reason).toBeUndefined()

    expect(() => approvalRequestFromEvent(event, 0)).toThrow(RangeError)
    expect(() => approvalRequestFromEvent(event, 24 * 60 * 60_000 + 1)).toThrow(RangeError)

    const resolved = approvalResolvedEvent(
      "sess-1",
      2,
      { approvalId: "appr-1", approved: true, at: 1_700_000_001_000 },
      "turn-1",
    )
    expect(resolved.type).toBe("approval.resolved")
    expect(resolved.turnId).toBe("turn-1")
  })

  test("ApprovalManager exposes timeoutMs and validates sessionId and capability", async () => {
    const manager = new ApprovalManager({ timeoutMs: 1_000 })
    expect(manager.timeoutMs).toBe(1_000)

    await expect(
      manager.offer({
        id: "appr-1",
        sessionId: "bad session id!",
        action: "run",
        capability: "process",
      }),
    ).rejects.toThrow(TypeError)

    await expect(
      manager.offer({
        id: "appr-2",
        sessionId: "sess-1",
        action: "run",
        capability: "",
      }),
    ).rejects.toThrow(TypeError)

    manager.close()
  })
})

describe("verification review and availability edges", () => {
  test("runNifraReview rejects non-boolean strict and reports spawn-failed for missing binary", async () => {
    await expect(
      runNifraReview({
        cwd: process.cwd(),
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime guard for invalid strict type
        strict: "yes" as unknown as boolean,
      }),
    ).rejects.toThrow(TypeError)

    const missing = await runNifraReview({
      cwd: process.cwd(),
      command: "/nonexistent/nifra-binary-xyz",
      strict: true,
      diff: "HEAD",
    })
    expect(missing).toEqual({
      name: "review",
      ok: false,
      status: null,
      errorCode: "spawn-failed",
    })
  })

  test("isVerificationAvailable checks executable paths and PATH lookups", () => {
    expect(isVerificationAvailable("test", { cwd: process.cwd() })).toBe(true)
    expect(
      isVerificationAvailable("check", {
        cwd: process.cwd(),
        command: "/nonexistent/nifra-missing-cmd",
      }),
    ).toBe(false)
    expect(
      isVerificationAvailable("check", {
        cwd: process.cwd(),
        command: "definitely-not-a-real-binary-nifra-xyz",
        env: { PATH: "" },
      }),
    ).toBe(false)
  })

  test("createVerificationRepairTask handles unavailable and null-status failures", () => {
    expect(
      createVerificationRepairTask(
        { name: "check", ok: false, status: null, unavailable: true, error: "missing" },
        "/tmp",
      ),
    ).toBeUndefined()

    const task = createVerificationRepairTask(
      { name: "test", ok: false, status: null, output: "fail", report: { a: 1 }, stack: "st" },
      "/tmp",
    )
    expect(task?.reason).toBe("test failed")
    expect(task?.stack).toBe("st")
  })

  test("runNifraVerification marks missing binary as unavailable", async () => {
    const res = await runNifraVerification("check", {
      cwd: process.cwd(),
      command: "/nonexistent/nifra-missing-bin",
    })
    expect(res.ok).toBe(false)
    expect(res.unavailable).toBe(true)
  })
})

describe("ReplayBackend & readReplayEvents", () => {
  const sampleEvents: AgentEvent[] = [
    {
      version: 1,
      sessionId: "orig-session",
      seq: 0,
      at: 1_700_000_000_000,
      type: "session.started",
      snapshot: {
        version: 1,
        id: "orig-session",
        backend: "replay",
        cwd: "/tmp",
        status: "running",
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        lastSeq: 0,
        capabilities: ["replay"],
      },
    },
    {
      version: 1,
      sessionId: "orig-session",
      seq: 1,
      at: 1_700_000_000_001,
      type: "assistant.message",
      turnId: "t1",
      text: "hello",
    },
  ]

  test("constructor validates events, serializability, and delayMs bounds", () => {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime validation of invalid events array
    expect(() => new ReplayBackend({ events: "bad" as unknown as AgentEvent[] })).toThrow(TypeError)
    expect(
      () =>
        new ReplayBackend({
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing non-cloneable payload rejection
          events: [{ ...sampleEvents[1]!, extra: () => {} } as unknown as AgentEvent],
        }),
    ).toThrow(TypeError)
    expect(() => new ReplayBackend({ events: sampleEvents, delayMs: -1 })).toThrow(RangeError)
    expect(() => new ReplayBackend({ events: sampleEvents, delayMs: 60_001 })).toThrow(RangeError)
    expect(() => new ReplayBackend({ events: sampleEvents, delayMs: 1.5 })).toThrow(RangeError)
  })

  test("createSession validates cwd, capabilities, sessionId, and duplicates", async () => {
    const backend = new ReplayBackend({ events: sampleEvents })
    await expect(backend.createSession({ cwd: "" })).rejects.toThrow(TypeError)
    await expect(backend.createSession({ cwd: "/tmp/bad\0path" })).rejects.toThrow(TypeError)
    await expect(
      backend.createSession({ cwd: "/tmp", capabilities: ["bad cap!"] }),
    ).rejects.toThrow(TypeError)
    await expect(backend.createSession({ cwd: "/tmp", sessionId: "bad id!" })).rejects.toThrow(
      TypeError,
    )

    const snap = await backend.createSession({
      cwd: "/tmp",
      sessionId: "s1",
      capabilities: ["replay"],
    })
    expect(snap.id).toBe("s1")
    await expect(backend.createSession({ cwd: "/tmp", sessionId: "s1" })).rejects.toThrow(
      "session already exists",
    )

    expect((await backend.snapshot("s1")).id).toBe("s1")
    const reloaded = await backend.reload("s1")
    expect(reloaded.revision).toBe("replay:2")
    await backend.cancel("s1") // no-op when idle
    await expect(backend.snapshot("missing")).rejects.toThrow("unknown session")
    await backend.close("s1")
  })

  test("replays remapped events, enforces busy state, supports abort signal, delay, and long cancel reason", async () => {
    const backend = new ReplayBackend({ events: sampleEvents, delayMs: 5 })
    await backend.createSession({ cwd: "/tmp", sessionId: "s-run" })

    // Normal replay with remapped session.started snapshot
    const collected: AgentEvent[] = []
    for await (const ev of backend.send({ sessionId: "s-run", message: "go" })) {
      collected.push(ev)
    }
    expect(collected[0]?.type).toBe("session.started")
    if (collected[0]?.type === "session.started") {
      expect(collected[0].snapshot.id).toBe("s-run")
    }
    expect(collected.at(-1)?.type).toBe("session.completed")

    // Busy check & cancel with >512 char reason
    const ac = new AbortController()
    const stream1 = backend.send({ sessionId: "s-run", message: "first", signal: ac.signal })
    const busyStream = backend.send({ sessionId: "s-run", message: "second" })
    const busyEvents = (async () => {
      const out: AgentEvent[] = []
      for await (const e of busyStream) out.push(e)
      return out
    })()
    await expect(busyEvents).rejects.toThrow("busy")

    await backend.cancel("s-run", "r".repeat(600))
    const stoppedEvents: AgentEvent[] = []
    for await (const e of stream1) stoppedEvents.push(e)
    const stopped = stoppedEvents.find((e) => e.type === "session.stopped")
    expect(stopped?.type).toBe("session.stopped")
    if (stopped?.type === "session.stopped") {
      expect(stopped.reason?.length).toBe(512)
    }

    // Pre-aborted signal cancels immediately
    const preAborted = new AbortController()
    preAborted.abort()
    const abortedEvents: AgentEvent[] = []
    for await (const e of backend.send({
      sessionId: "s-run",
      message: "aborted",
      signal: preAborted.signal,
    })) {
      abortedEvents.push(e)
    }
    expect(abortedEvents.some((e) => e.type === "session.stopped")).toBe(true)

    // Mid-delay external signal abort
    const slowBackend = new ReplayBackend({ events: sampleEvents, delayMs: 50 })
    await slowBackend.createSession({ cwd: "/tmp", sessionId: "s-abort" })
    const midAc = new AbortController()
    const midStream = slowBackend.send({
      sessionId: "s-abort",
      message: "slow",
      signal: midAc.signal,
    })
    setTimeout(() => midAc.abort(), 10)
    const midEvents: AgentEvent[] = []
    for await (const e of midStream) midEvents.push(e)
    expect(midEvents.some((e) => e.type === "session.stopped")).toBe(true)

    await slowBackend.close("s-abort")
    await backend.close("s-run")
  })

  test("readReplayEvents parses valid JSONL and rejects invalid events", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-replay-"))
    try {
      const validPath = join(dir, "valid.jsonl")
      writeFileSync(
        validPath,
        `\n${JSON.stringify(sampleEvents[0])}\n\n${JSON.stringify(sampleEvents[1])}\n`,
      )
      const parsed = await readReplayEvents(validPath)
      expect(parsed.length).toBe(2)

      const invalidPath = join(dir, "invalid.jsonl")
      writeFileSync(invalidPath, `${JSON.stringify({ notAnEvent: true })}\n`)
      await expect(readReplayEvents(invalidPath)).rejects.toThrow("invalid event")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("extensions discovery, validation, getters, and error paths", () => {
  test("discoverExtensions and validateExtensionModule handle missing dirs, valid files, and syntax errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-ext-"))
    try {
      expect(await discoverExtensions(dir)).toEqual([])

      const extDir = join(dir, ".nifra/extensions")
      mkdirSync(extDir, { recursive: true })
      const okFile = join(extDir, "b.ts")
      const jsFile = join(extDir, "a.js")
      const ignoredFile = join(extDir, "notes.txt")
      writeFileSync(okFile, "export default function() {}\n")
      writeFileSync(jsFile, "export default function() {}\n")
      writeFileSync(ignoredFile, "ignore me")

      const found = await discoverExtensions(dir)
      expect(found).toEqual([".nifra/extensions/a.js", ".nifra/extensions/b.ts"])

      await validateExtensionModule(okFile)
      await validateExtensionModule(jsFile)

      const badFile = join(extDir, "broken.ts")
      writeFileSync(badFile, "export default function( { }\n")
      await expect(validateExtensionModule(badFile)).rejects.toThrow("extension validation failed")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("ExtensionHost exposes getters, rejects invalid/duplicate registrations, path escapes, and dispose errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-exthost-"))
    try {
      const extDir = join(dir, ".nifra/extensions")
      mkdirSync(extDir, { recursive: true })

      const fullExt = join(extDir, "full.ts")
      writeFileSync(
        fullExt,
        `
        export const id = "full-ext"
        export const capabilities = ["read"]
        export default function (ctx) {
          ctx.registerCommand("ping", () => "pong")
          ctx.registerTool({ name: "t1", description: "d", capabilities: ["read"], execute: () => 1 })
          ctx.registerWorkflow("wf1", () => ({ id: "s1", kind: "task", run: () => "ok" }))
          ctx.registerSubagent({ name: "sub1", description: "d", prompt: "p" })
          ctx.registerProvider({ name: "prov1", description: "d" })
          ctx.on("ev1", () => {})
          return { dispose() { throw new Error("dispose-boom") } }
        }
        `,
      )

      const host = new ExtensionHost({
        cwd: dir,
        roots: [".nifra/extensions/full.ts"],
        trustedCapabilities: ["read"],
      })
      const r1 = await host.reload()
      expect(r1.rolledBack).toBe(false)
      expect(host.availableCommands).toEqual(["ping"])
      expect(host.availableTools.map((t) => t.name)).toEqual(["t1"])
      expect(host.availableWorkflows).toEqual(["wf1"])
      expect(host.availableSubagents.map((s) => s.name)).toEqual(["sub1"])
      expect(host.availableProviders.map((p) => p.name)).toEqual(["prov1"])
      expect(host.command("ping")).toBeDefined()
      expect(host.tool("t1")).toBeDefined()
      expect(host.workflow("wf1")).toBeDefined()
      expect(host.subagent("sub1")).toBeDefined()
      expect(host.provider("prov1")).toBeDefined()
      await expect(host.runWorkflow("missing")).rejects.toThrow("unknown extension workflow")
      await host.emit("ev1", { ok: true })
      await expect(host.close()).rejects.toThrow("dispose-boom")

      // Invalid names & missing default export & path escape
      const badCases: Array<[string, string, string]> = [
        ["no-default.ts", "export const x = 1", "no default factory"],
        [
          "bad-cmd.ts",
          'export default (c) => c.registerCommand("BAD!", () => {})',
          "invalid extension command",
        ],
        [
          "dup-cmd.ts",
          'export default (c) => { c.registerCommand("ok", () => {}); c.registerCommand("ok", () => {}) }',
          "duplicate extension command",
        ],
        [
          "bad-tool.ts",
          'export default (c) => c.registerTool({ name: "BAD!", description: "d", execute: () => {} })',
          "invalid extension tool",
        ],
        [
          "dup-tool.ts",
          'export default (c) => { c.registerTool({ name: "a", description: "d", execute: () => {} }); c.registerTool({ name: "a", description: "d", execute: () => {} }) }',
          "duplicate extension tool",
        ],
        [
          "untrusted-tool.ts",
          'export default (c) => c.registerTool({ name: "a", description: "d", capabilities: ["write"], execute: () => {} })',
          "untrusted capability",
        ],
        [
          "bad-wf.ts",
          'export default (c) => c.registerWorkflow("BAD!", () => ({ id: "1", kind: "task", run: () => 1 }))',
          "invalid extension workflow",
        ],
        [
          "dup-wf.ts",
          'export default (c) => { c.registerWorkflow("a", () => ({ id: "1", kind: "task", run: () => 1 })); c.registerWorkflow("a", () => ({ id: "1", kind: "task", run: () => 1 })) }',
          "duplicate extension workflow",
        ],
        [
          "bad-sub.ts",
          'export default (c) => c.registerSubagent({ name: "BAD!", description: "d", prompt: "p" })',
          "invalid extension subagent",
        ],
        [
          "dup-sub.ts",
          'export default (c) => { c.registerSubagent({ name: "a", description: "d", prompt: "p" }); c.registerSubagent({ name: "a", description: "d", prompt: "p" }) }',
          "duplicate extension subagent",
        ],
        [
          "bad-prov.ts",
          'export default (c) => c.registerProvider({ name: "BAD!", description: "d" })',
          "invalid extension provider",
        ],
        [
          "dup-prov.ts",
          'export default (c) => { c.registerProvider({ name: "a", description: "d" }); c.registerProvider({ name: "a", description: "d" }) }',
          "duplicate extension provider",
        ],
        ["bad-ev.ts", 'export default (c) => c.on("BAD!", () => {})', "invalid extension event"],
      ]
      for (const [filename, code, expectedError] of badCases) {
        const file = join(extDir, filename)
        writeFileSync(file, code)
        const h = new ExtensionHost({
          cwd: dir,
          roots: [`.nifra/extensions/${filename}`],
          trustedCapabilities: ["read"],
        })
        const res = await h.reload()
        expect(res.rolledBack).toBe(true)
        expect(res.error).toContain(expectedError)
      }

      // Path escape
      const escapeHost = new ExtensionHost({
        cwd: dir,
        roots: ["../outside.ts"],
      })
      const escRes = await escapeHost.reload()
      expect(escRes.rolledBack).toBe(true)
      expect(escRes.error).toContain("escapes project root")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
