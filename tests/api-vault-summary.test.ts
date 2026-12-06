import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApi } from "../apps/api/src/server.ts";
import { ADDR, CLOCK, FakeChain, agentRecord, seededStore, testConfig } from "./api-support.ts";

const stored = {
  availableLiquidity: "7000000",
  totalReserved: "2000000",
  totalDisbursed: "1000000",
  principalRepaid: "0",
  interestReceived: "0",
  asOfBlock: "1200000",
};

class FlakyChain extends FakeChain {
  failing = new Set<string>();
  override async vaultAccounting(vault: string) {
    if (this.failing.has(vault.toLowerCase())) throw new Error("rpc hiccup");
    return super.vaultAccounting(vault);
  }
}

function agents() {
  return [
    agentRecord({ agentId: "7", vault: ADDR(0xa3), accounting: stored }),
    agentRecord({ agentId: "8", vault: ADDR(0xa4), accounting: null }),
  ];
}

test("vault summary is live and fresh when every read succeeds", async () => {
  const chain = new FlakyChain(() => CLOCK);
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: seededStore({ agents: agents() }),
    chain,
    now: () => CLOCK,
  });
  const body = (await api.app.inject({ method: "GET", url: "/api/vaults/summary" })).json();
  assert.equal(body.vaults, 2);
  assert.equal(body.availableLiquidity, "50000000000");
  assert.equal(body.stale, false);
  await api.app.close();
});

test("vault summary falls back to stored accounting and marks itself stale", async () => {
  const chain = new FlakyChain(() => CLOCK);
  chain.failing.add(ADDR(0xa3).toLowerCase());
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: seededStore({ agents: agents() }),
    chain,
    now: () => CLOCK,
  });
  const body = (await api.app.inject({ method: "GET", url: "/api/vaults/summary" })).json();
  assert.equal(body.availableLiquidity, (25_000_000_000n + 7_000_000n).toString());
  assert.equal(body.totalReserved, "2000000");
  assert.equal(body.totalDisbursed, "1000000");
  assert.equal(body.stale, true);
  await api.app.close();
});

test("vault summary without a chain serves stored accounting as stale", async () => {
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: seededStore({ agents: agents() }),
    now: () => CLOCK,
  });
  const body = (await api.app.inject({ method: "GET", url: "/api/vaults/summary" })).json();
  assert.equal(body.availableLiquidity, "7000000");
  assert.equal(body.asOfBlock, "0");
  assert.equal(body.stale, true);
  await api.app.close();
});
