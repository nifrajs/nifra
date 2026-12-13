import type { ReconciliationScanPage } from "../durable-execution.ts"
import type { ReconciliationLease } from "../reconciliation-worker.ts"
import { parse as parseWire, stringify as stringifyWire } from "../wire.ts"
import { clone } from "./backend.ts"

// -------------------------------------------------------------------------------------------------
// PostgreSQL

/** Describe rows returned by a PostgreSQL query. */
export interface PostgresQueryResult {
  readonly rows: readonly Record<string, unknown>[]
  readonly rowCount?: number
}

/** Supply the query interface required by the PostgreSQL adapter. */
export interface PostgresClient {
  query(sql: string, values?: readonly unknown[]): Promise<PostgresQueryResult>
}

/** Validate a table prefix before constructing SQL identifiers. */
export function sqlIdentifier(value: string): string {
  // PostgreSQL truncates identifiers to 63 bytes. Reserve `_records_reconcile` (18 bytes), the
  // longest suffix this adapter appends, so two accepted prefixes can never collapse to one name.
  if (!/^[a-z_][a-z0-9_]{0,44}$/u.test(value)) throw new TypeError("invalid SQL table prefix")
  return value
}

/** Explicit static-analysis boundary: every substitution is a validated, internal SQL fragment. */
export function sqlIdentifiers(
  strings: TemplateStringsArray,
  ...values: readonly string[]
): string {
  for (const value of values) {
    if (!/^(?:[a-z_][a-z0-9_]{0,62}|\?(?:,\?)*)$/u.test(value)) {
      throw new TypeError("invalid SQL identifier fragment")
    }
  }
  return strings.reduce((sql, part, index) => sql + part + (values[index] ?? ""), "")
}

/** Build a positional placeholder list for SQLite. */
export function sqlPlaceholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",")
}

/** Decode a persisted wire payload when the row exists. */
export function recordFromRow<T>(row: Record<string, unknown> | undefined): T | undefined {
  if (row === undefined) return undefined
  const payload = row.payload
  const text = typeof payload === "string" ? payload : JSON.stringify(payload)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The adapter reads the same record kind it serialized using the wire codec.
  return clone(parseWire(text) as T)
}

/** A scan page from up to `limit + 1` rows: the first `limit` as records, with a cursor at the last of
 * them when a row is left over. */
export function scanPage<T>(
  rows: readonly Record<string, unknown>[],
  limit: number,
): ReconciliationScanPage<T> {
  const page = rows.slice(0, limit)
  return Object.freeze({
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Each mapped element is an existing row, so recordFromRow decodes its payload.
    records: Object.freeze(page.map((row) => recordFromRow<T>(row) as T)),
    ...(rows.length > limit ? { cursor: String(page.at(-1)?.id) } : undefined),
  })
}

/** Read the reconciliation lease represented by a query row. */
export function leaseFromRow(row: Record<string, unknown>): ReconciliationLease {
  return Object.freeze({
    name: String(row.name),
    owner: String(row.owner),
    token: String(row.token),
    expiresAt: Number(row.expires_at),
    ...(row.cursor === null || row.cursor === undefined
      ? undefined
      : { cursor: String(row.cursor) }),
  })
}

/** Encode a durable record for storage in a SQL column. */
export function serializeRecord(record: unknown): string {
  return stringifyWire(record)
}

/** Fields indexed separately from the stored wire payload. */
export interface VersionedRecord {
  readonly version: number
  readonly state?: string
  readonly updatedAt?: number
}
