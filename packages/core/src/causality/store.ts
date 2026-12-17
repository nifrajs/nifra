import { DEFAULT_TIMELINE_LIMIT, identity, MAX_TIMELINE_LIMIT } from "./graph.ts"
import { parseCausalityRecord } from "./parse.ts"
import {
  CausalityCapacityError,
  CausalityConflictError,
  type CausalityGraphStore,
  type CausalityRecord,
} from "./types.ts"

interface MemoryEntry {
  readonly sequence: number
  readonly canonical: string
  readonly record: CausalityRecord
}

/** Set limits on the in-memory execution history. */
export interface MemoryCausalityStoreOptions {
  /** Global record bound. Default 10,000. */
  readonly maxRecords?: number
  /** In-memory evidence disappears on restart and is rejected in production unless explicitly allowed. */
  readonly allowInProduction?: boolean
}

const timelineCursor = (entry: MemoryEntry): string =>
  `${entry.record.node.at.toString(36)}:${entry.sequence.toString(36)}`

function timelineLimit(value: number | undefined): number {
  const limit = value ?? DEFAULT_TIMELINE_LIMIT
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_TIMELINE_LIMIT) {
    throw new RangeError(
      `causality: timeline limit must be an integer from 1 to ${MAX_TIMELINE_LIMIT}`,
    )
  }
  return limit
}

/** Bounded dev/test graph store. Production callers should provide a durable adapter. */
export function createMemoryCausalityStore(
  options: MemoryCausalityStoreOptions = {},
): CausalityGraphStore {
  if (
    typeof process !== "undefined" &&
    process.env.NODE_ENV === "production" &&
    !options.allowInProduction
  ) {
    throw new Error(
      "causality: the memory store is not durable; configure a production graph adapter",
    )
  }
  const maxRecords = options.maxRecords ?? 10_000
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1) {
    throw new RangeError("causality: maxRecords must be a positive safe integer")
  }
  const byNode = new Map<string, MemoryEntry>()
  const byExecution = new Map<string, MemoryEntry[]>()
  let sequence = 0

  return {
    async record(input) {
      const parsed = parseCausalityRecord(input)
      if (!parsed.success) throw new TypeError(`causality: invalid record (${parsed.reason})`)
      const record = parsed.record
      const key = `${record.executionId}\n${record.node.kind}\n${record.node.id}`
      const canonical = JSON.stringify(record)
      const prior = byNode.get(key)
      if (prior !== undefined) {
        if (prior.canonical !== canonical) {
          throw new CausalityConflictError(record.executionId, record.node)
        }
        return "duplicate"
      }
      if (byNode.size >= maxRecords) throw new CausalityCapacityError(maxRecords)
      const entry = Object.freeze({ sequence: sequence++, canonical, record })
      byNode.set(key, entry)
      const execution = byExecution.get(record.executionId) ?? []
      execution.push(entry)
      byExecution.set(record.executionId, execution)
      return "inserted"
    },
    async timeline(rawExecutionId, query = {}) {
      const executionId = identity(rawExecutionId, "executionId")
      const limit = timelineLimit(query.limit)
      const entries = [...(byExecution.get(executionId) ?? [])].sort(
        (left, right) =>
          left.record.node.at - right.record.node.at || left.sequence - right.sequence,
      )
      let start = 0
      if (query.after !== undefined) {
        const index = entries.findIndex((entry) => timelineCursor(entry) === query.after)
        if (index < 0) throw new TypeError("causality: invalid timeline cursor")
        start = index + 1
      }
      const selected = entries.slice(start, start + limit)
      const hasMore = start + selected.length < entries.length
      const items = Object.freeze(
        selected.map((entry) =>
          Object.freeze({ cursor: timelineCursor(entry), record: entry.record }),
        ),
      )
      const last = selected.at(-1)
      return Object.freeze(
        hasMore && last !== undefined ? { items, nextCursor: timelineCursor(last) } : { items },
      )
    },
  }
}
