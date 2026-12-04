import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore } from "../apps/api/src/store.ts";
import { buildApi } from "../apps/api/src/server.ts";
import { FakeChain, CLOCK, testConfig } from "./api-support.ts";

test("agent skill guide is served as markdown with the documented contract", async () => {
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: new MemoryStore(),
    chain: new FakeChain(() => CLOCK),
    now: () => CLOCK,
  });

  const response = await api.app.inject({ method: "GET", url: "/agent-skill.md" });
  assert.equal(response.statusCode, 200);
  assert.match(String(response.headers["content-type"]), /^text\/markdown/);
  assert.match(String(response.headers["cache-control"]), /max-age=\d+/);

  const body = response.body;
  for (const required of [
    "/api/agents/onboard",
    "instifi.lender.policy.v1",
    "Idempotency-Key",
  ]) {
    assert.ok(body.includes(required), `guide must mention ${required}`);
  }
  await api.close();
});
