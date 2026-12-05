import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {
  applyMigrations,
  checkSchema,
  checksum,
  loadMigrations,
  planMigrations,
  planRollback,
  rollbackMigrations,
  type AppliedMigration,
  type SqlClient,
} from "../apps/api/src/db/index.ts";
import { DATABASE_URL, withTempDatabase } from "./data-support.ts";

const migrations = loadMigrations();

test("migration files are complete and ordered", () => {
  assert.equal(migrations.length, 8);
  assert.deepEqual(
    migrations.map((migration) => migration.version),
    ["0000", "0001", "0002", "0003", "0004", "0005", "0006", "0007"],
  );
  for (const migration of migrations) {
    assert.ok(migration.upSql.trim().length > 0, `${migration.name} up is empty`);
    assert.ok(migration.downSql.trim().length > 0, `${migration.name} down is empty`);
    assert.match(migration.checksum, /^[0-9a-f]{64}$/);
  }
});

test("checksum is stable and content-sensitive", () => {
  const original = "CREATE TABLE t (id integer);";
  assert.equal(checksum(original), checksum(original));
  assert.equal(checksum("a\r\nb"), checksum("a\nb"));
  assert.notEqual(checksum(original), checksum(`${original} `));
});

test("planMigrations skips applied versions and reports checksum mismatch", () => {
  const empty = planMigrations(migrations, []);
  assert.equal(empty.pending.length, migrations.length);
  assert.equal(empty.skipped.length, 0);

  const applied: AppliedMigration[] = migrations.map((migration) => ({
    version: migration.version,
    name: migration.name,
    checksum: migration.checksum,
  }));
  const done = planMigrations(migrations, applied);
  assert.equal(done.pending.length, 0);
  assert.equal(done.skipped.length, migrations.length);
  assert.equal(done.mismatch.length, 0);

  const tampered = planMigrations(migrations, [
    { ...applied[0], checksum: "f".repeat(64) },
  ]);
  assert.equal(tampered.mismatch.length, 1);
  assert.equal(tampered.mismatch[0].version, "0000");
});

test("planRollback treats 0000 as the teardown sentinel", () => {
  const applied: AppliedMigration[] = migrations.map((migration) => ({
    version: migration.version,
    name: migration.name,
    checksum: migration.checksum,
  }));

  const keepTwo = planRollback(migrations, applied, "0002");
  assert.deepEqual(
    keepTwo.rollback.map((migration) => migration.version),
    migrations
      .filter((migration) => migration.version > "0002")
      .map((migration) => migration.version)
      .reverse(),
  );
  assert.equal(keepTwo.remaining.length, 3);

  const teardown = planRollback(migrations, applied, "0000");
  assert.deepEqual(
    teardown.rollback.map((migration) => migration.version),
    migrations.map((migration) => migration.version).reverse(),
  );
  assert.equal(teardown.remaining.length, 0);
});

test("INV-D01 migration apply is idempotent on a scratch database", { skip: !DATABASE_URL }, async () => {
  await withTempDatabase(async (url) => {
    const client = new pg.Client({ connectionString: url, application_name: "instifi-migrate-test" });
    await client.connect();
    const sql = client as unknown as SqlClient;
    try {
      const first = await applyMigrations(sql);
      assert.equal(first.applied.length, migrations.length);
      assert.equal(first.skipped, 0);
      assert.equal(first.head, migrations[migrations.length - 1]!.version);

      const second = await applyMigrations(sql);
      assert.equal(second.applied.length, 0);
      assert.equal(second.skipped, 7);
      assert.equal(second.head, "0006");

      const report = await checkSchema(sql);
      assert.equal(report.migrations, 7);
      assert.equal(report.tables, 18);
      assert.equal(report.floatColumns, 0);

      const rolledBack = await rollbackMigrations(sql, { to: "0000" });
      assert.equal(rolledBack.rolledBack.length, 7);
      assert.equal(rolledBack.remaining, 0);

      const afterDown = await client.query(
        `SELECT count(*)::int AS count FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      );
      assert.equal(afterDown.rows[0].count, 1, "only schema_migrations survives teardown");

      const again = await applyMigrations(sql);
      assert.equal(again.applied.length, migrations.length);
      const reportAgain = await checkSchema(sql);
      assert.equal(reportAgain.tables, 18);
      assert.equal(reportAgain.floatColumns, 0);

      await client.query(
        `UPDATE schema_migrations SET checksum = $1 WHERE version = '0001'`,
        ["0".repeat(64)],
      );
      await assert.rejects(() => applyMigrations(sql), /checksum mismatch for 0001/);
      await assert.rejects(() => checkSchema(sql), /checksum mismatch for 0001/);
    } finally {
      await client.end();
    }
  });
});
