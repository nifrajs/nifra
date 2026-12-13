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
  type PostgresClient,
  recordFromRow,
  scanPage,
  serializeRecord,
  sqlIdentifier,
  sqlIdentifiers,
  type VersionedRecord,
} from "./sql.ts"

/** Persist versioned execution records in PostgreSQL. */
export class PostgresDurableRecordBackend implements DurableRecordBackend {
  readonly recordsTable: string
  readonly leasesTable: string
  constructor(
    private readonly client: PostgresClient,
    options: { readonly tablePrefix?: string } = {},
  ) {
    const prefix = sqlIdentifier(options.tablePrefix ?? "nifra_durable")
    this.recordsTable = `${prefix}_records`
    this.leasesTable = `${prefix}_leases`
  }

  async migrate(): Promise<void> {
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    await this.client.query(
      sqlIdentifiers`CREATE TABLE IF NOT EXISTS ${this.recordsTable} (kind TEXT NOT NULL, id TEXT NOT NULL, state TEXT NOT NULL, updated_at BIGINT NOT NULL, version BIGINT NOT NULL, payload JSONB NOT NULL, PRIMARY KEY (kind, id))`,
    )
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    await this.client.query(
      sqlIdentifiers`CREATE INDEX IF NOT EXISTS ${this.recordsTable}_reconcile ON ${this.recordsTable} (kind, state, updated_at, id)`,
    )
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    await this.client.query(
      sqlIdentifiers`CREATE TABLE IF NOT EXISTS ${this.leasesTable} (name TEXT PRIMARY KEY, owner TEXT, token TEXT, expires_at BIGINT NOT NULL DEFAULT 0, cursor TEXT)`,
    )
  }

  async create(kind: DurableRecordKind, id: string, record: VersionedRecord): Promise<boolean> {
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    const result = await this.client.query(
      sqlIdentifiers`INSERT INTO ${this.recordsTable} (kind,id,state,updated_at,version,payload) VALUES ($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT DO NOTHING RETURNING id`,
      [
        kind,
        id,
        record.state ?? "",
        record.updatedAt ?? 0,
        record.version,
        serializeRecord(record),
      ],
    )
    return result.rows.length === 1
  }
  async get<T extends { readonly version: number }>(
    kind: DurableRecordKind,
    id: string,
  ): Promise<T | undefined> {
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    const result = await this.client.query(
      sqlIdentifiers`SELECT payload FROM ${this.recordsTable} WHERE kind=$1 AND id=$2`,
      [kind, id],
    )
    return recordFromRow<T>(result.rows[0])
  }
  async compareAndSet(
    kind: DurableRecordKind,
    id: string,
    expectedVersion: number,
    record: VersionedRecord,
  ): Promise<boolean> {
    if (record.version !== expectedVersion + 1) return false
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    const result = await this.client.query(
      sqlIdentifiers`UPDATE ${this.recordsTable} SET state=$4,updated_at=$5,version=$6,payload=$7::jsonb WHERE kind=$1 AND id=$2 AND version=$3 RETURNING id`,
      [
        kind,
        id,
        expectedVersion,
        record.state ?? "",
        record.updatedAt ?? 0,
        record.version,
        serializeRecord(record),
      ],
    )
    return result.rows.length === 1
  }
  async scan<T extends { readonly state: string; readonly updatedAt: number }>(
    kind: DurableRecordKind,
    input: ReconciliationScanOptions<string>,
  ): Promise<ReconciliationScanPage<T>> {
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    const result = await this.client.query(
      sqlIdentifiers`SELECT id,payload FROM ${this.recordsTable} WHERE kind=$1 AND state = ANY($2::text[]) AND ($3::bigint IS NULL OR updated_at <= $3) AND ($4::text IS NULL OR id > $4) ORDER BY id LIMIT $5`,
      [kind, input.states, input.updatedBefore ?? null, input.cursor ?? null, input.limit + 1],
    )
    return scanPage<T>(result.rows, input.limit)
  }
  async acquireLease(
    input: Parameters<DurableRecordBackend["acquireLease"]>[0],
  ): Promise<ReconciliationLease | undefined> {
    const token = crypto.randomUUID()
    const expiresAt = input.now + input.leaseMs
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    const result = await this.client.query(
      sqlIdentifiers`INSERT INTO ${this.leasesTable} (name,owner,token,expires_at) VALUES ($1,$2,$3,$4) ON CONFLICT (name) DO UPDATE SET owner=EXCLUDED.owner,token=EXCLUDED.token,expires_at=EXCLUDED.expires_at WHERE ${this.leasesTable}.expires_at <= $5 RETURNING name,owner,token,expires_at,cursor`,
      [input.name, input.owner, token, expiresAt, input.now],
    )
    const row = result.rows[0]
    if (row === undefined) return undefined
    return leaseFromRow(row)
  }
  async renewLease(input: Parameters<DurableRecordBackend["renewLease"]>[0]): Promise<boolean> {
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    const result = await this.client.query(
      sqlIdentifiers`UPDATE ${this.leasesTable} SET expires_at=$4 WHERE name=$1 AND owner=$2 AND token=$3 AND expires_at>$5 RETURNING name`,
      [input.name, input.owner, input.token, input.now + input.leaseMs, input.now],
    )
    return result.rows.length === 1
  }
  async checkpointLease(
    input: Parameters<DurableRecordBackend["checkpointLease"]>[0],
  ): Promise<boolean> {
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    const result = await this.client.query(
      sqlIdentifiers`UPDATE ${this.leasesTable} SET cursor=$4 WHERE name=$1 AND owner=$2 AND token=$3 RETURNING name`,
      [input.name, input.owner, input.token, input.cursor ?? null],
    )
    return result.rows.length === 1
  }
  async releaseLease(input: Parameters<DurableRecordBackend["releaseLease"]>[0]): Promise<boolean> {
    // nifra-expect sql-dynamic: interpolates a validated sqlIdentifier table name, which SQL cannot bind as a parameter
    const result = await this.client.query(
      sqlIdentifiers`UPDATE ${this.leasesTable} SET owner=NULL,token=NULL,expires_at=0 WHERE name=$1 AND owner=$2 AND token=$3 RETURNING name`,
      [input.name, input.owner, input.token],
    )
    return result.rows.length === 1
  }
}

/** Expose durable execution stores over PostgreSQL. */
export class PostgresDurableExecutionAdapter implements DurableExecutionAdapter {
  readonly effects: DurableEffectStore
  readonly approvals: ApprovalStore
  readonly sagas: SagaStore
  readonly leases: ReconciliationLeaseStore
  readonly backend: PostgresDurableRecordBackend
  constructor(client: PostgresClient, options: { readonly tablePrefix?: string } = {}) {
    this.backend = new PostgresDurableRecordBackend(client, options)
    const views = createDurableExecutionAdapter(this.backend)
    this.effects = views.effects
    this.approvals = views.approvals
    this.sagas = views.sagas
    this.leases = views.leases
  }
  migrate(): Promise<void> {
    return this.backend.migrate()
  }
}
