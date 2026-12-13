/**
 * Shared content-free decoder primitives for orchestration and run-lifecycle contracts.
 * Kept internal so neither module duplicates validation or exposes parser internals.
 */

/**
 * Keys that represent raw model, prompt, or tool payload content. Any record carrying one of these
 * is rejected by the strict parsers even if it would otherwise fit the size cap.
 */
export const FORBIDDEN_CONTENT_KEYS: readonly string[] = Object.freeze([
  "prompt",
  "text",
  "input",
  "output",
  "report",
  "message",
  "payload",
  "body",
  "args",
  "content",
  "response",
  "completion",
])

/** Thrown by every parser in orchestration and run-lifecycle on malformed or content-bearing input. Fails closed. */
export class RunContractError extends Error {
  constructor(readonly reason: string) {
    super(`orchestration contract: ${reason}`)
    this.name = "RunContractError"
  }
}

export const HEX64 = /^[0-9a-f]{64}$/

export function assertNoForbiddenKeys(record: Record<string, unknown>, where: string): void {
  for (const key of FORBIDDEN_CONTENT_KEYS) {
    if (key in record) throw new RunContractError(`${where} carries forbidden content key '${key}'`)
  }
}

export function readNonEmptyString(
  record: Record<string, unknown>,
  key: string,
  where: string,
): string {
  const value = record[key]
  if (typeof value !== "string" || value.length === 0)
    throw new RunContractError(`${where}.${key} must be a non-empty string`)
  return value
}

export function readNonNegInt(record: Record<string, unknown>, key: string, where: string): number {
  const value = record[key]
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new RunContractError(`${where}.${key} must be a non-negative integer`)
  return value
}
