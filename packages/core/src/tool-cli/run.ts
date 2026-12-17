import {
  DEFAULT_TOOL_MAX_BYTES,
  executeTool,
  type ToolCallOptions,
  type ToolCallResult,
  type ToolError,
} from "../tool-contract.ts"
import { flagsOf } from "./flags.ts"
import { parseInvocation } from "./input.ts"
import {
  type CliToolContract,
  TOOL_CLI_EXIT,
  type ToolCliOptions,
  type ToolCliStreams,
} from "./types.ts"
import { programUsage, toolUsage } from "./usage.ts"

/**
 * Run one command line against `tools`. Resolves to the exit code; it never throws for anything a
 * user typed. `argv` excludes the runtime and script (`process.argv.slice(2)`).
 */
export async function runToolCli(
  tools: readonly CliToolContract[],
  argv: readonly string[],
  options: ToolCliOptions,
): Promise<number> {
  const { program, streams, maxInputBytes, protoPoisoning, ...callOptions } = options
  const names = new Set<string>()
  for (const tool of tools) {
    if (names.has(tool.name)) throw new TypeError(`runToolCli: duplicate tool ${tool.name}`)
    names.add(tool.name)
  }
  const cap = maxInputBytes ?? DEFAULT_TOOL_MAX_BYTES
  if (!Number.isSafeInteger(cap) || cap <= 0) {
    throw new RangeError("runToolCli: maxInputBytes must be a positive safe integer")
  }
  const io = streams ?? processStreams()
  const policy = protoPoisoning ?? "reject"

  const [first, ...rest] = argv
  if (first === undefined) {
    io.stderr.write(programUsage(program, tools))
    return TOOL_CLI_EXIT.usage
  }
  if (first === "--help" || first === "-h") {
    io.stdout.write(programUsage(program, tools))
    return TOOL_CLI_EXIT.ok
  }
  const tool = tools.find((candidate) => candidate.name === first)
  if (tool === undefined) {
    io.stderr.write(
      `${program}: unknown tool ${JSON.stringify(first)}\n\n${programUsage(program, tools)}`,
    )
    return TOOL_CLI_EXIT.usage
  }

  const flags = flagsOf(tool)
  const parsed = await parseInvocation(rest, flags, { io, cap, policy })
  if (parsed.kind === "help") {
    io.stdout.write(toolUsage(program, tool, flags))
    return TOOL_CLI_EXIT.ok
  }
  if (parsed.kind === "usage") {
    io.stderr.write(
      `${program} ${tool.name}: ${parsed.message}\nRun \`${program} ${tool.name} --help\` for its options.\n`,
    )
    return TOOL_CLI_EXIT.usage
  }

  const { invocation } = parsed
  const call: { -readonly [Key in keyof ToolCallOptions]: ToolCallOptions[Key] } = {
    ...callOptions,
    dryRun: invocation.dryRun,
  }
  if (invocation.approval !== undefined) call.approval = invocation.approval
  const result = await executeTool(tool, invocation.input, call)
  return report(result, { program, tool, json: invocation.json, io })
}

function report(
  result: ToolCallResult<unknown>,
  context: {
    readonly program: string
    readonly tool: CliToolContract
    readonly json: boolean
    readonly io: ToolCliStreams
  },
): number {
  const { io, program, tool } = context
  const code = result.ok ? TOOL_CLI_EXIT.ok : exitCodeOf(result.error.code)
  let text: string | undefined
  try {
    if (context.json) {
      text = JSON.stringify(
        result.ok
          ? { ok: true, output: result.output, dryRun: result.dryRun, evidence: result.evidence }
          : { ok: false, error: result.error, dryRun: result.dryRun, evidence: result.evidence },
      )
    } else if (result.ok && result.output !== undefined) {
      text = JSON.stringify(result.output, null, 2)
    }
  } catch {
    io.stderr.write(`${program} ${tool.name}: the result is not JSON-serializable\n`)
    return TOOL_CLI_EXIT.failed
  }
  if (text !== undefined) io.stdout.write(`${text}\n`)
  if (context.json) return code
  if (result.ok) {
    if (result.dryRun)
      io.stderr.write(`${program} ${tool.name}: dry run admitted; nothing executed\n`)
    return code
  }
  io.stderr.write(failureText(program, tool, result.error))
  return code
}

function failureText(program: string, tool: CliToolContract, error: ToolError): string {
  const lines = [`${program} ${tool.name}: ${error.code} (${error.stage})`]
  for (const issue of error.issues ?? []) lines.push(`  ${issuePath(issue.path)}: ${issue.message}`)
  if (error.code === "approval_required" || error.code === "approval_denied") {
    lines.push(
      tool.approval.kind === "threshold"
        ? `  approve with --approve-level ${tool.approval.level}`
        : "  approve with --yes",
    )
  }
  return `${lines.join("\n")}\n`
}

function issuePath(path: readonly unknown[] | undefined): string {
  if (path === undefined || path.length === 0) return "input"
  const keys = path.map((segment) =>
    segment !== null && typeof segment === "object" && "key" in segment ? segment.key : segment,
  )
  return keys.map((key) => (typeof key === "symbol" ? key.toString() : String(key))).join(".")
}

function exitCodeOf(code: ToolError["code"]): number {
  switch (code) {
    case "input_invalid":
      return TOOL_CLI_EXIT.usage
    case "capability_denied":
    case "execution_policy_unsatisfied":
    case "approval_required":
    case "approval_denied":
      return TOOL_CLI_EXIT.refused
    default:
      return TOOL_CLI_EXIT.failed
  }
}

function processStreams(): ToolCliStreams {
  const host: unknown = Reflect.get(globalThis, "process")
  const stream = (name: string): unknown =>
    host !== null && typeof host === "object" ? Reflect.get(host, name) : undefined
  const stdout = stream("stdout")
  const stderr = stream("stderr")
  const stdin = stream("stdin")
  if (!isWritable(stdout) || !isWritable(stderr)) {
    throw new TypeError("runToolCli: this runtime has no process streams; pass `streams`")
  }
  return isReadable(stdin) ? { stdout, stderr, stdin } : { stdout, stderr }
}

function isWritable(value: unknown): value is { write(chunk: string): unknown } {
  return (
    value !== null && typeof value === "object" && typeof Reflect.get(value, "write") === "function"
  )
}

function isReadable(value: unknown): value is AsyncIterable<Uint8Array | string> {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof Reflect.get(value, Symbol.asyncIterator) === "function"
  )
}
