import type { ProtoPoisoning } from "@nifrajs/kit/server/proto-guard"
import type { ToolCallOptions, ToolContract } from "../tool-contract.ts"

/** Process exit codes `runToolCli` resolves to. */
export const TOOL_CLI_EXIT: Readonly<{ ok: 0; failed: 1; usage: 2; refused: 3 }> = Object.freeze({
  ok: 0,
  failed: 1,
  usage: 2,
  refused: 3,
})

/** Where the CLI writes. `process.stdout` / `process.stderr` / `process.stdin` satisfy it. */
export interface ToolCliStreams {
  readonly stdout: { write(chunk: string): unknown }
  readonly stderr: { write(chunk: string): unknown }
  /** Read by `--input -`. */
  readonly stdin?: AsyncIterable<Uint8Array | string>
}

/** Configure command naming, streams and JSON input limits. */
export interface ToolCliOptions extends Omit<ToolCallOptions, "approval" | "dryRun" | "ledger"> {
  /** The command name shown in usage text. */
  readonly program: string
  /** Default: the process streams. */
  readonly streams?: ToolCliStreams
  /** Cap on `--input` JSON, inline or from stdin, in UTF-8 bytes. Default 1 MiB. */
  readonly maxInputBytes?: number
  /** Prototype-poisoning policy for every JSON value read. Default `"reject"`. */
  readonly protoPoisoning?: ProtoPoisoning
}

/** A heterogeneous tool list. Each contract still validates its own input at execution. */
// biome-ignore lint/suspicious/noExplicitAny: a heterogeneous tool list is erased at this boundary; each contract validates at execution.
export type CliToolContract = ToolContract<any, any>
