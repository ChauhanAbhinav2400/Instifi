import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApi } from "../apps/api/src/server.ts";
import { CLOCK, FakeChain, agentRecord, seededStore, testConfig } from "./api-support.ts";

test("diagnostics composes a redacted, secret-free projection", async () => {
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig({
      rpcUrl: "https://user:pass@rpc.example.org/v2/SECRET_KEY?apikey=SECRET",
      topics: { market: "0.0.11", decisions: "0.0.12", economics: "0.0.13" },
    }),
    store: seededStore({ agents: [agentRecord()] }),
    chain,
    now: () => clock.t,
  });
  const response = await api.app.inject({ method: "GET", url: "/api/diagnostics" });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.checkedAt, CLOCK);
  assert.equal(body.api.version, "1.4.0");
  assert.equal(body.network.chainId, 31337);
  assert.equal(body.network.rpcHost, "rpc.example.org");
  assert.equal(body.network.blockNumber, chain.block);
  assert.equal(body.capabilities.hcs, false);
  assert.equal(body.oracle.price, chain.price);
  assert.equal(body.oracle.stale, false);
  assert.equal(body.contracts.CreditMarketplace.codePresent, true);
  assert.ok(body.mcp.tools.includes("get_oracle"));
  assert.equal(body.hcs.marketTopic, "0.0.11");
  assert.equal(body.indexer.status, "ok");
  assert.equal(typeof body.database.latencyMs, "number");
  const raw = response.body;
  assert.ok(!raw.includes("SECRET"), "no RPC key leaks");
  assert.ok(!raw.includes("pass@"), "no RPC credentials leak");
  assert.ok(!raw.includes("v2/"), "no RPC path leaks");
  await api.app.close();
});

test("diagnostics reports an unconfigured RPC without reading the chain", async () => {
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: seededStore(),
    now: () => CLOCK,
  });
  const response = await api.app.inject({ method: "GET", url: "/api/diagnostics" });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.network.rpcHost, "Not configured");
  assert.equal(body.api.status, "degraded");
  assert.equal(body.contracts.CreditMarketplace.codePresent, false);
  await api.app.close();
});
