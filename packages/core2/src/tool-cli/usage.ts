import type { Flag } from "./flags.ts"
import type { CliToolContract } from "./types.ts"

/** List commands for the supplied program. */
export function programUsage(program: string, tools: readonly CliToolContract[]): string {
  const width = Math.max(0, ...tools.map((tool) => tool.name.length))
  const rows = tools.map((tool) => `  ${tool.name.padEnd(width)}  ${oneLine(tool.description)}`)
  return [
    `Usage: ${program} <tool> [options]`,
    "",
    "Tools:",
    ...rows,
    "",
    `Run \`${program} <tool> --help\` for a tool's options.`,
    "",
  ].join("\n")
}

/** Render options and arguments for a tool. */
export function toolUsage(
  program: string,
  tool: CliToolContract,
  flags: ReadonlyMap<string, Flag>,
): string {
  const rows: [string, string][] = []
  for (const flag of flags.values()) {
    const value = flag.kind === "boolean" && !flag.repeated ? "" : ` <${flag.kind}>`
    const spelling =
      flag.kind === "boolean" && !flag.repeated
        ? `--${flag.name} / --no-${flag.name}`
        : `--${flag.name}${value}`
    const notes = [
      flag.required ? "required" : undefined,
      flag.repeated ? "repeatable" : undefined,
      flag.description === undefined ? undefined : oneLine(flag.description),
    ].filter((note) => note !== undefined)
    rows.push([spelling, notes.join("; ")])
  }
  rows.push([
    "--input <json>|-",
    "the whole input as JSON, `-` reads stdin; options above override its fields",
  ])
  rows.push(["--dry-run", "admit the call without running it"])
  if (tool.approval.kind === "required")
    rows.push(["--yes", "approve this call (the tool requires approval)"])
  if (tool.approval.kind === "threshold") {
    rows.push(["--approve-level <n>", `approve at level n; this tool needs ${tool.approval.level}`])
  }
  rows.push(["--json", "print the result envelope as JSON"])
  const width = Math.max(...rows.map(([spelling]) => spelling.length))
  return [
    `Usage: ${program} ${tool.name} [options]`,
    "",
    oneLine(tool.description),
    "",
    "Options:",
    ...rows.map(([spelling, note]) => `  ${spelling.padEnd(width)}  ${note}`.trimEnd()),
    "",
  ].join("\n")
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}
