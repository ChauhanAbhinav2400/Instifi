import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Migration engine for `scripts/migrate.ts` (plan `30-data.md` §6).
 *
 * The migration chain is the schema authority. Drizzle is the TypeScript type
 * source only; `pnpm db:check` compares the recorded checksums with the files on
 * disk, so a hand-edited, already-applied migration fails the run.
 */

export const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "migrations",
);

export interface MigrationFile {
  version: string;
  name: string;
  upFile: string;
  downFile: string;
  upSql: string;
  downSql: string;
  checksum: string;
}

export interface AppliedMigration {
  version: string;
  name: string;
  checksum: string;
  appliedAt?: string;
  durationMs?: number;
}

export interface MigrationPlan {
  pending: MigrationFile[];
  skipped: AppliedMigration[];
  mismatch: Array<{ version: string; expected: string; found: string }>;
}

export interface RollbackPlan {
  rollback: MigrationFile[];
  remaining: AppliedMigration[];
  mismatch: Array<{ version: string; expected: string; found: string }>;
}

/** Query surface shared by `pg.Client`, `pg.Pool` and test doubles. */
export interface SqlClient {
  query(text: string, values?: readonly unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

const VERSION = /^([0-9]{4})_([a-z0-9_]+)\.up\.sql$/;

export function checksum(sql: string): string {
  return createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
}

export function loadMigrations(dir: string = MIGRATIONS_DIR): MigrationFile[] {
  const entries = fs.readdirSync(dir).sort();
  const migrations: MigrationFile[] = [];
  for (const entry of entries) {
    const match = VERSION.exec(entry);
    if (!match) continue;
    const version = match[1];
    const name = `${version}_${match[2]}`;
    const downFile = entry.replace(/\.up\.sql$/, ".down.sql");
    const downPath = path.join(dir, downFile);
    if (!fs.existsSync(downPath)) {
      throw new Error(`migration ${name} has no down file (${downFile})`);
    }
    const upSql = fs.readFileSync(path.join(dir, entry), "utf8");
    const downSql = fs.readFileSync(downPath, "utf8");
    migrations.push({
      version,
      name,
      upFile: entry,
      downFile,
      upSql,
      downSql,
      checksum: checksum(upSql),
    });
  }
  const versions = new Set<string>();
  for (const migration of migrations) {
    if (versions.has(migration.version)) {
      throw new Error(`duplicate migration version ${migration.version}`);
    }
    versions.add(migration.version);
  }
  return migrations.sort((a, b) => a.version.localeCompare(b.version));
}

function mismatches(
  migrations: MigrationFile[],
  applied: AppliedMigration[],
): Array<{ version: string; expected: string; found: string }> {
  const byVersion = new Map(migrations.map((migration) => [migration.version, migration]));
  const result: Array<{ version: string; expected: string; found: string }> = [];
  for (const row of applied) {
    const file = byVersion.get(row.version);
    if (!file) continue;
    if (file.checksum !== row.checksum) {
      result.push({ version: row.version, expected: file.checksum, found: row.checksum });
    }
  }
  return result;
}

export function planMigrations(
  migrations: MigrationFile[],
  applied: AppliedMigration[],
): MigrationPlan {
  const appliedVersions = new Set(applied.map((row) => row.version));
  return {
    pending: migrations.filter((migration) => !appliedVersions.has(migration.version)),
    skipped: applied.filter((row) => migrations.some((m) => m.version === row.version)),
    mismatch: mismatches(migrations, applied),
  };
}

export function planRollback(
  migrations: MigrationFile[],
  applied: AppliedMigration[],
  toVersion: string,
): RollbackPlan {
  // `0000` is the teardown sentinel: rollback everything, including 0000, so a
  // round-trip test can start from an empty schema. Any other target keeps the
  // named version applied (`--to 0003` leaves 0003 as the head).
  const keep = (version: string) => (toVersion === "0000" ? false : version <= toVersion);
  const rollback = applied
    .filter((row) => !keep(row.version))
    .sort((a, b) => b.version.localeCompare(a.version))
    .map((row) => {
      const file = migrations.find((migration) => migration.version === row.version);
      if (!file) throw new Error(`applied migration ${row.version} has no file on disk`);
      return file;
    });
  const remaining = applied
    .filter((row) => keep(row.version))
    .sort((a, b) => a.version.localeCompare(b.version));
  return { rollback, remaining, mismatch: mismatches(migrations, applied) };
}

export const LEDGER_DDL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version text NOT NULL, name text NOT NULL, checksum text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(), duration_ms integer NOT NULL,
  CONSTRAINT schema_migrations_pkey PRIMARY KEY (version),
  CONSTRAINT schema_migrations_version_check CHECK (version ~ '^[0-9]{4}$'),
  CONSTRAINT schema_migrations_duration_check CHECK (duration_ms >= 0)
);
`;

export const ADVISORY_LOCK_KEY = "instifi:migrate";

/** Tables created by the chain, excluding nothing. Used by `db:check`. */
export const SCHEMA_TABLES = [
  "schema_migrations",
  "agents",
  "requests",
  "offers",
  "loans",
  "installments",
  "chain_events",
  "indexer_cursors",
  "onboarding_records",
  "decisions",
  "hcs_messages",
  "hcs_mirror_cursors",
  "outbox",
  "vault_snapshots",
  "identity_snapshots",
  "economics_receipts",
  "faucet_claims",
  "audit_records",
] as const;

function assertKnownApplied(
  migrations: MigrationFile[],
  applied: AppliedMigration[],
): void {
  const known = new Set(migrations.map((migration) => migration.version));
  const orphaned = applied.filter((row) => !known.has(row.version)).map((row) => row.version);
  if (orphaned.length > 0) {
    throw new Error(
      `applied migrations have no file on disk: ${orphaned.join(", ")} (restore the append-only chain)`,
    );
  }
}

export async function readApplied(client: SqlClient): Promise<AppliedMigration[]> {
  const { rows } = await client.query(
    `SELECT version, name, checksum, applied_at, duration_ms
       FROM schema_migrations ORDER BY version ASC`,
  );
  return rows.map((row) => ({
    version: String(row.version),
    name: String(row.name),
    checksum: String(row.checksum),
    appliedAt: row.applied_at instanceof Date ? row.applied_at.toISOString() : String(row.applied_at),
    durationMs: Number(row.duration_ms),
  }));
}

export interface MigrateResult {
  applied: string[];
  skipped: number;
  head: string | null;
}

export interface MigrationLogger {
  (line: string): void;
}

export async function applyMigrations(
  client: SqlClient,
  options: { dir?: string; log?: MigrationLogger } = {},
): Promise<MigrateResult> {
  const log = options.log ?? (() => {});
  const migrations = loadMigrations(options.dir);

  // Session-level advisory lock: held for the whole run on this connection, so
  // two deploy jobs cannot interleave between bootstrap and the first migration.
  await client.query(`SELECT pg_advisory_lock(hashtext($1))`, [ADVISORY_LOCK_KEY]);
  try {
    await client.query(LEDGER_DDL);

    const applied = await readApplied(client);
    assertKnownApplied(migrations, applied);
    const plan = planMigrations(migrations, applied);
    if (plan.mismatch.length > 0) {
      const first = plan.mismatch[0];
      throw new Error(
        `checksum mismatch for ${first.version}: applied=${first.found} on-disk=${first.expected}`,
      );
    }

    const appliedNow: string[] = [];
    for (const migration of plan.pending) {
      const startedAt = performance.now();
      await client.query("BEGIN");
      try {
        await client.query(migration.upSql);
        const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
        await client.query(
          `INSERT INTO schema_migrations (version, name, checksum, duration_ms)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (version) DO UPDATE
             SET name = excluded.name, checksum = excluded.checksum, duration_ms = excluded.duration_ms`,
          [migration.version, migration.name, migration.checksum, durationMs],
        );
        await client.query("COMMIT");
        appliedNow.push(migration.version);
        log(`[migrate] ${migration.name} up ${durationMs}ms`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }

    const head = appliedNow.at(-1) ?? applied.at(-1)?.version ?? null;
    log(
      `[migrate] applied=${appliedNow.length} skipped=${plan.skipped.length} head=${head ?? "none"}`,
    );
    return { applied: appliedNow, skipped: plan.skipped.length, head };
  } finally {
    await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [ADVISORY_LOCK_KEY]);
  }
}

export async function rollbackMigrations(
  client: SqlClient,
  options: { to: string; dir?: string; log?: MigrationLogger },
): Promise<{ rolledBack: string[]; remaining: number }> {
  const log = options.log ?? (() => {});
  const migrations = loadMigrations(options.dir);
  await client.query(LEDGER_DDL);
  const applied = await readApplied(client);
  assertKnownApplied(migrations, applied);
  const plan = planRollback(migrations, applied, options.to);
  if (plan.mismatch.length > 0) {
    const first = plan.mismatch[0];
    throw new Error(
      `checksum mismatch for ${first.version}: applied=${first.found} on-disk=${first.expected}`,
    );
  }
  const rolledBack: string[] = [];
  for (const migration of plan.rollback) {
    const startedAt = performance.now();
    await client.query("BEGIN");
    try {
      await client.query(migration.downSql);
      await client.query(`DELETE FROM schema_migrations WHERE version = $1`, [migration.version]);
      await client.query("COMMIT");
      rolledBack.push(migration.version);
      log(
        `[migrate] ${migration.name} down ${Math.max(0, Math.round(performance.now() - startedAt))}ms`,
      );
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  const remaining = plan.remaining.length;
  log(`[migrate] rolled_back=${rolledBack.length} remaining=${remaining}`);
  return { rolledBack, remaining };
}

export interface SchemaReport {
  migrations: number;
  tables: number;
  floatColumns: number;
}

/**
 * Drift check: every file applied, no checksum mismatch, no forbidden float
 * column and no expected table missing.
 */
export async function checkSchema(
  client: SqlClient,
  options: { dir?: string } = {},
): Promise<SchemaReport> {
  const migrations = loadMigrations(options.dir);
  const applied = await readApplied(client);
  assertKnownApplied(migrations, applied);
  const plan = planMigrations(migrations, applied);
  if (plan.mismatch.length > 0) {
    const first = plan.mismatch[0];
    throw new Error(
      `checksum mismatch for ${first.version}: applied=${first.found} on-disk=${first.expected}`,
    );
  }
  if (plan.pending.length > 0) {
    throw new Error(
      `pending migrations: ${plan.pending.map((migration) => migration.name).join(", ")}`,
    );
  }
  const { rows: tableRows } = await client.query(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
  );
  const names = new Set(tableRows.map((row) => String(row.table_name)));
  const missing = SCHEMA_TABLES.filter((table) => !names.has(table));
  if (missing.length > 0) {
    throw new Error(`schema is missing tables: ${missing.join(", ")}`);
  }
  const { rows: floatRows } = await client.query(
    `SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public'
        AND data_type IN ('real', 'double precision')
        AND table_name <> 'schema_migrations'`,
  );
  return {
    migrations: applied.length,
    tables: names.size,
    floatColumns: floatRows.length,
  };
}

const TEST_DATABASE = /_(test|template)(\?|$)/;

/** Plan §9: a test run never points at a deployed database. */
export function assertSafeTestDatabaseUrl(url: string): void {
  const database = url.split("?")[0].split("/").pop() ?? "";
  if (!TEST_DATABASE.test(url) && !/(_test|_template)$/.test(database)) {
    throw new Error(
      `refusing to run tests against database "${database}": name must end in _test or _template`,
    );
  }
}