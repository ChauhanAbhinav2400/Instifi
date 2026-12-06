import { test } from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { createDb } from "../apps/api/src/db/index.ts";
import { PostgresStore } from "../apps/api/src/store.ts";

// Neither pool connects until a query runs, so no database is needed.
const URL = "postgres://nobody@127.0.0.1:1/instifi_test";

function captureStderr(run: () => void): string[] {
  const lines: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    run();
  } finally {
    process.stderr.write = original;
  }
  return lines;
}

for (const [label, open] of [
  ["createDb", () => createDb(URL, "instifi-test").pool],
  ["PostgresStore", () => (new PostgresStore(URL) as unknown as { pool: Pool }).pool],
] as const) {
  test(`${label} logs a pool error without crashing`, async () => {
    const pool = open();
    const lines = captureStderr(() => {
      pool.emit("error", new Error("terminating connection due to administrator command"));
    });
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]!);
    assert.equal(entry.level, "error");
    assert.equal(entry.message, "database pool error");
    assert.match(entry.error, /administrator command/);
    await pool.end();
  });
}
