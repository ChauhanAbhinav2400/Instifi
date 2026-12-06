import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApi } from "../apps/api/src/server.ts";
import { MemoryStore } from "../apps/api/src/store.ts";
import { CLOCK, FakeChain, testConfig } from "./api-support.ts";

test("an unexpected route error is reported to onInternalError and the body stays generic", async () => {
  const chain = new FakeChain(() => CLOCK);
  (chain as unknown as { transactionReceipt: () => Promise<never> }).transactionReceipt = async () => {
    throw new Error("duplicate key value violates unique constraint");
  };
  const seen: Array<{ message: string; url: string }> = [];
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: new MemoryStore(),
    chain,
    now: () => CLOCK,
    onInternalError: (error, context) => seen.push({ message: (error as Error).message, url: context.url }),
  });
  const response = await api.app.inject({
    method: "POST",
    url: "/api/sync/tx",
    headers: { "content-type": "application/json" },
    payload: { hash: `0x${"ab".repeat(32)}` },
  });
  assert.equal(response.statusCode, 500);
  assert.equal(response.json().error.code, "internal_error");
  assert.doesNotMatch(response.body, /duplicate key/);
  assert.deepEqual(seen, [{ message: "duplicate key value violates unique constraint", url: "/api/sync/tx" }]);
  await api.close();
});
