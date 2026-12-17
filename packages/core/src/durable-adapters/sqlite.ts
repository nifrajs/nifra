import type {
  ApprovalStore,
  DurableEffectStore,
  ReconciliationScanOptions,
  ReconciliationScanPage,
  SagaStore,
} from "../durable-execution.ts"
import type { ReconciliationLease, ReconciliationLeaseStore } from "../reconciliation-worker.ts"
import {
  createDurableExecutionAdapter,
  type DurableExecutionAdapter,
  type DurableRecordBackend,
  type DurableRecordKind,
} from "./backend.ts"
import {
  leaseFromRow,
  recordFromRow,
  scanPage,
  serializeRecord,
  sqlIdentifier,
  sqlIdentifiers,
  sqlPlaceholders,
  type VersionedRecord,
} from "./sql.ts"

// -------------------------------------------------------------------------------------------------
// SQLite (Bun SQLite and compatible drivers)

/** Report changes from a SQLite write. */
export interface SQLiteRunResult {
  readonly changes: number
}

/** Expose bound reads and writes on a prepared statement. */
export interface SQLiteStatement {
  run(...values: readonly unknown[]): SQLiteRunResult
  get(...values: readonly unknown[]): Record<string, unknown> | null | undefined
  all(...values: readonly unknown[]): readonly (Record<string, unknown> | undefined)[]
}

/** Provide the SQLite operations used by the record backend. */
export interface SQLiteClient {
  exec(sql: string): unknown
  query(sql: string): SQLiteStatement
}

/** Persist versioned execution records in SQLite. */
export class SQLiteDurableRecordBackend implements DurableRecordBackend {
  readonly recordsTable: string
  readonly leasesTable: string
  constructor(
    private readonly client: SQLiteClient,
    options: { readonly tablePrefix?: string } = {},
  ) {
    const prefix = sqlIdentifier(options.tablePrefix ?? "nifra_durable")
    this.recordsTable = `${prefix}_records`
    this.leasesTable = `${prefix}_leases`
  }
  migrate(): void {
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    this.client.exec(
      sqlIdentifiers`CREATE TABLE IF NOT EXISTS ${this.recordsTable} (kind TEXT NOT NULL, id TEXT NOT NULL, state TEXT NOT NULL, updated_at INTEGER NOT NULL, version INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (kind,id));CREATE INDEX IF NOT EXISTS ${this.recordsTable}_reconcile ON ${this.recordsTable} (kind,state,updated_at,id);CREATE TABLE IF NOT EXISTS ${this.leasesTable} (name TEXT PRIMARY KEY, owner TEXT, token TEXT, expires_at INTEGER NOT NULL DEFAULT 0, cursor TEXT);`,
    )
  }
  async create(kind: DurableRecordKind, id: string, record: VersionedRecord): Promise<boolean> {
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    const result = this.client
      .query(
        sqlIdentifiers`INSERT OR IGNORE INTO ${this.recordsTable} (kind,id,state,updated_at,version,payload) VALUES (?,?,?,?,?,?)`,
      )
      .run(
        kind,
        id,
        record.state ?? "",
        record.updatedAt ?? 0,
        record.version,
        serializeRecord(record),
      )
    return result.changes === 1
  }
  async get<T extends { readonly version: number }>(
    kind: DurableRecordKind,
    id: string,
  ): Promise<T | undefined> {
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    const row = this.client
      .query(sqlIdentifiers`SELECT payload FROM ${this.recordsTable} WHERE kind=? AND id=?`)
      .get(kind, id)
    return recordFromRow<T>(row ?? undefined)
  }
  async compareAndSet(
    kind: DurableRecordKind,
    id: string,
    expectedVersion: number,
    record: VersionedRecord,
  ): Promise<boolean> {
    if (record.version !== expectedVersion + 1) return false
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    const result = this.client
      .query(
        sqlIdentifiers`UPDATE ${this.recordsTable} SET state=?,updated_at=?,version=?,payload=? WHERE kind=? AND id=? AND version=?`,
      )
      .run(
        record.state ?? "",
        record.updatedAt ?? 0,
        record.version,
        serializeRecord(record),
        kind,
        id,
        expectedVersion,
      )
    return result.changes === 1
  }
  async scan<T extends { readonly state: string; readonly updatedAt: number }>(
    kind: DurableRecordKind,
    input: ReconciliationScanOptions<string>,
  ): Promise<ReconciliationScanPage<T>> {
    if (input.states.length === 0) return { records: [] }
    const placeholders = sqlPlaceholders(input.states.length)
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name (and static ?-placeholders), which SQL cannot bind as a parameter
    const rows = this.client
      .query(
        sqlIdentifiers`SELECT id,payload FROM ${this.recordsTable} WHERE kind=? AND state IN (${placeholders}) AND (? IS NULL OR updated_at <= ?) AND (? IS NULL OR id > ?) ORDER BY id LIMIT ?`,
      )
      .all(
        kind,
        ...input.states,
        input.updatedBefore ?? null,
        input.updatedBefore ?? null,
        input.cursor ?? null,
        input.cursor ?? null,
        input.limit + 1,
      )
    return scanPage<T>(
      rows.filter((row): row is Record<string, unknown> => row !== undefined),
      input.limit,
    )
  }
  async acquireLease(
    input: Parameters<DurableRecordBackend["acquireLease"]>[0],
  ): Promise<ReconciliationLease | undefined> {
    const token = crypto.randomUUID()
    const expiresAt = input.now + input.leaseMs
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    const row = this.client
      .query(
        sqlIdentifiers`INSERT INTO ${this.leasesTable} (name,owner,token,expires_at) VALUES (?,?,?,?) ON CONFLICT(name) DO UPDATE SET owner=excluded.owner,token=excluded.token,expires_at=excluded.expires_at WHERE ${this.leasesTable}.expires_at <= ? RETURNING name,owner,token,expires_at,cursor`,
      )
      .get(input.name, input.owner, token, expiresAt, input.now)
    if (row === undefined || row === null) return undefined
    return leaseFromRow(row)
  }
  async renewLease(input: Parameters<DurableRecordBackend["renewLease"]>[0]): Promise<boolean> {
    return (
      // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
      this.client
        .query(
          sqlIdentifiers`UPDATE ${this.leasesTable} SET expires_at=? WHERE name=? AND owner=? AND token=? AND expires_at>?`,
        )
        .run(input.now + input.leaseMs, input.name, input.owner, input.token, input.now).changes ===
      1
    )
  }
  async checkpointLease(
    input: Parameters<DurableRecordBackend["checkpointLease"]>[0],
  ): Promise<boolean> {
    return (
      // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
      this.client
        .query(
          sqlIdentifiers`UPDATE ${this.leasesTable} SET cursor=? WHERE name=? AND owner=? AND token=?`,
        )
        .run(input.cursor ?? null, input.name, input.owner, input.token).changes === 1
    )
  }
  async releaseLease(input: Parameters<DurableRecordBackend["releaseLease"]>[0]): Promise<boolean> {
    return (
      // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
      this.client
        .query(
          sqlIdentifiers`UPDATE ${this.leasesTable} SET owner=NULL,token=NULL,expires_at=0 WHERE name=? AND owner=? AND token=?`,
        )
        .run(input.name, input.owner, input.token).changes === 1
    )
  }
}

/** Expose durable execution stores over SQLite. */
export class SQLiteDurableExecutionAdapter implements DurableExecutionAdapter {
  readonly effects: DurableEffectStore
  readonly approvals: ApprovalStore
  readonly sagas: SagaStore
  readonly leases: ReconciliationLeaseStore
  readonly backend: SQLiteDurableRecordBackend
  constructor(client: SQLiteClient, options: { readonly tablePrefix?: string } = {}) {
    this.backend = new SQLiteDurableRecordBackend(client, options)
    const views = createDurableExecutionAdapter(this.backend)
    this.effects = views.effects
    this.approvals = views.approvals
    this.sagas = views.sagas
    this.leases = views.leases
  }
  migrate(): void {
    this.backend.migrate()
  }
}
