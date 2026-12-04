import test from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../apps/api/src/errors.ts";
import { openStore } from "../apps/api/src/db/index.ts";
import { DATABASE_URL } from "./data-support.ts";

test("missing DATABASE_URL fails closed outside NODE_ENV=test", async () => {
  const store = openStore({ databaseUrl: null, env: {} });
  assert.equal(store.disabled, true);
  assert.equal(store.kind, "disabled");

  await assert.rejects(
    () => store.execute("SELECT 1"),
    (error: unknown) => error instanceof AppError && error.code === "not_configured",
  );
  await assert.rejects(
    () => store.transaction(async () => 1),
    (error: unknown) => error instanceof AppError && error.code === "not_configured",
  );
  await assert.rejects(
    () => store.enqueueOutbox({
      chainId: 296,
      kind: "HCS_MARKET",
      dedupeKey: "x",
      topicId: null,
      payload: {},
    }),
    (error: unknown) => error instanceof AppError && error.code === "not_configured",
  );

  const health = await store.health();
  assert.equal(health.ok, false);
  assert.match(health.detail ?? "", /DATABASE_URL/);
  await store.close();
});

test("NODE_ENV=test may use the in-memory fixture", async () => {
  const store = openStore({ databaseUrl: "", env: { NODE_ENV: "test" } });
  assert.equal(store.kind, "memory");
  assert.equal(store.disabled, false);

  const result = await store.enqueueOutbox({
    chainId: 296,
    kind: "HCS_MARKET",
    dedupeKey: "296:0x01:0",
    topicId: "0.0.5005",
    payload: { ok: true },
  });
  assert.equal(result.inserted, true);
  assert.equal(await store.countRows("outbox"), 1);
  await store.close();
});

test("a configured DATABASE_URL yields a working postgres store", { skip: !DATABASE_URL }, async () => {
  assert.ok(DATABASE_URL);
  const store = openStore({ databaseUrl: DATABASE_URL, applicationName: "instifi-store-test" });
  assert.equal(store.kind, "postgres");
  assert.equal(store.disabled, false);
  try {
    const health = await store.health();
    assert.equal(health.ok, true);
    const rows = await store.query<{ value: number }>("SELECT 1 AS value");
    assert.equal(Number(rows[0].value), 1);
  } finally {
    await store.close();
  }
});